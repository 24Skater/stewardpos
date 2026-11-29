import crypto from 'crypto';
import { z } from 'zod';
import db from './database';
import { audit, isSyntheticPrincipal } from './audit';
import { isFeatureOn } from './features';
import type { AuthRequest } from '../api/middleware/auth';
import type { GiftCard } from '../adapters/db/giftCardLedger';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors';

/**
 * Gift cards: a cents ledger per card. The balance is always the ledger sum (see migration 046);
 * the plaintext code exists only in the return value of `issue` and is never stored or logged,
 * only its SHA-256 hash and last four characters.
 *
 * Expiry of gift-card balances is regulated in many US states: check your local rules before
 * setting `giftCardExpiryMonths`.
 */

/** No 0/O/1/I/L, and no U: 30 symbols, an even count, which Luhn mod N needs to catch every single-character typo. */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
export const CODE_LENGTH = 16;
const N = CODE_ALPHABET.length;
/** A typo guard on one card, not a business rule: $10,000. */
export const GIFT_CARD_MAX_CENTS = 1_000_000;
/** How often the server runs `expireDue`. */
export const GIFT_CARD_EXPIRY_SWEEP_MS = 60 * 60 * 1000;

/** Store setting: months until an issued card expires; absent or null means never. */
export const giftCardConfigSchema = z.object({
  giftCardExpiryMonths: z.number().int().min(1).max(120).nullable().optional(),
});

const amountSchema = z.number().int().min(1).max(GIFT_CARD_MAX_CENTS);

/** Luhn mod N over the alphabet; `firstFactor` is 2 when computing a check character, 1 when validating one. */
function luhnSum(chars: string, firstFactor: 1 | 2): number {
  let factor = firstFactor;
  let sum = 0;
  for (let i = chars.length - 1; i >= 0; i--) {
    const addend = factor * CODE_ALPHABET.indexOf(chars[i]);
    factor = factor === 2 ? 1 : 2;
    sum += Math.floor(addend / N) + (addend % N);
  }
  return sum;
}

/** Uppercase and strip spaces and dashes, so a code typed or printed in groups matches. */
export function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]/g, '');
}

/** Whether `raw` is 16 alphabet characters ending in the right check character. */
export function isValidCode(raw: string): boolean {
  const code = normalizeCode(raw);
  if (code.length !== CODE_LENGTH || [...code].some((ch) => !CODE_ALPHABET.includes(ch))) return false;
  return luhnSum(code, 1) % N === 0;
}

/** 15 random characters plus a check character. Uses `crypto.randomInt`, never `Math.random`. */
export function generateCode(): string {
  let body = '';
  for (let i = 0; i < CODE_LENGTH - 1; i++) body += CODE_ALPHABET[crypto.randomInt(N)];
  return body + CODE_ALPHABET[(N - (luhnSum(body, 2) % N)) % N];
}

/** `ABCD-EFGH-JKMN-PQRS`, for printing; every input path normalizes it away again. */
export function formatCode(code: string): string {
  return code.replace(/(.{4})(?=.)/g, '$1-');
}

/** Unsalted on purpose: the code carries about 73 bits of entropy and must be findable by hash. */
export function hashCode(raw: string): string {
  return crypto.createHash('sha256').update(normalizeCode(raw)).digest('hex');
}

/** What `issue` returns; the only place the plaintext code ever appears. */
export interface IssuedGiftCard {
  id: string;
  code: string;
  last4: string;
  balanceCents: number;
  expiresAt: number | null;
}

function parseAmount(amountCents: number): number {
  const parsed = amountSchema.safeParse(amountCents);
  if (!parsed.success) {
    throw new ValidationError(`Amount must be whole cents from 1 to ${GIFT_CARD_MAX_CENTS}`);
  }
  return parsed.data;
}

/** Synthetic principals (till sessions, API keys) are not rows in `users`, so they have no actor id. */
function actorOf(req: Pick<AuthRequest, 'user'>): string | null {
  const id = req.user?.id;
  return id && !isSyntheticPrincipal(id) ? id : null;
}

async function featureSettings(): Promise<{ on: boolean; months: number | null }> {
  const settings = (await db.getAdapter().getSettings()) as Parameters<typeof isFeatureOn>[0] & {
    config?: { giftCardExpiryMonths?: number | null } | null;
  };
  return { on: isFeatureOn(settings, 'giftCards'), months: settings?.config?.giftCardExpiryMonths ?? null };
}

async function requireOn(): Promise<number | null> {
  const { on, months } = await featureSettings();
  if (!on) throw new ForbiddenError('Gift cards are not enabled for this store');
  return months;
}

/** Calendar months from `from`, in UTC. shortcut: Jan 31 + 1 month rolls into March; expiry to the day is not promised. */
function addMonths(from: number, months: number): number {
  const d = new Date(from);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.getTime();
}

export async function issue(req: AuthRequest, amountCents: number): Promise<IssuedGiftCard> {
  const months = await requireOn();
  const cents = parseAmount(amountCents);
  const code = generateCode();
  const expiresAt = months === null ? null : addMonths(Date.now(), months);
  const card = await db.getAdapter().createGiftCard({
    codeHash: hashCode(code),
    last4: code.slice(-4),
    amountCents: cents,
    expiresAt,
    actorId: actorOf(req),
  });
  await audit(req, {
    action: 'create',
    entity: 'gift_card',
    entityId: card.id,
    after: { last4: card.last4, amountCents: cents, expiresAt },
  });
  return { id: card.id, code: formatCode(code), last4: card.last4, balanceCents: card.balanceCents, expiresAt };
}

export async function reload(req: AuthRequest, cardId: string, amountCents: number): Promise<GiftCard> {
  await requireOn();
  const cents = parseAmount(amountCents);
  const adapter = db.getAdapter();
  const before = await adapter.getGiftCard(cardId);
  if (!before) throw new NotFoundError('Gift card');
  const card = await adapter.reloadGiftCard(cardId, cents, actorOf(req), Date.now());
  await audit(req, {
    action: 'update',
    entity: 'gift_card',
    entityId: card.id,
    before: { last4: before.last4, balanceCents: before.balanceCents },
    after: { last4: card.last4, balanceCents: card.balanceCents, reloadedCents: cents },
  });
  return card;
}

/** Refused once anything has been redeemed; writes off the remaining balance. */
export async function voidCard(req: AuthRequest, cardId: string): Promise<GiftCard> {
  await requireOn();
  const adapter = db.getAdapter();
  const before = await adapter.getGiftCard(cardId);
  if (!before) throw new NotFoundError('Gift card');
  const card = await adapter.voidGiftCard(cardId, actorOf(req));
  await audit(req, {
    action: 'update',
    entity: 'gift_card',
    entityId: card.id,
    before: { last4: before.last4, status: before.status, balanceCents: before.balanceCents },
    after: { last4: card.last4, status: card.status, balanceCents: card.balanceCents },
  });
  return card;
}

/** Resolves a typed or scanned code to its card. A bad check character is rejected before any lookup. */
export async function findByCode(code: string): Promise<GiftCard> {
  if (!isValidCode(code)) throw new ValidationError('That is not a valid gift card code');
  const card = await db.getAdapter().findGiftCardByHash(hashCode(code));
  if (!card) throw new NotFoundError('Gift card');
  return card;
}

/**
 * Standalone redemption (its own transaction). Checkout must instead use the adapter's
 * `redeemGiftCardTx` inside the order transaction so the redemption and the sale commit together.
 */
export async function redeem(
  code: string,
  amountCents: number,
  ctx: { orderId?: string | null; actorId?: string | null } = {}
): Promise<GiftCard> {
  await requireOn();
  const card = await findByCode(code);
  return db.getAdapter().redeemGiftCard({
    cardId: card.id,
    amountCents,
    orderId: ctx.orderId ?? null,
    actorId: ctx.actorId ?? null,
    nowMs: Date.now(),
  });
}

/** The ledger sum, in cents. */
export async function balance(cardId: string): Promise<number> {
  const card = await db.getAdapter().getGiftCard(cardId);
  if (!card) throw new NotFoundError('Gift card');
  return card.balanceCents;
}

/** Writes `expire` rows for active cards past their date; returns how many were expired. */
export async function expireDue(nowMs: number = Date.now()): Promise<number> {
  if (!(await featureSettings()).on) return 0;
  return db.getAdapter().expireGiftCards(nowMs);
}
