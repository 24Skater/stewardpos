import crypto from 'crypto';
import { z } from 'zod';
import db from './database';
import { audit, isSyntheticPrincipal } from './audit';
import { isFeatureOn } from './features';
import type { AuthRequest } from '../api/middleware/auth';
import type { GiftCard, GiftCardLiabilityCents } from '../adapters/db/giftCardLedger';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors';
import { assertNotLocked, recordFailure } from './giftCardLockout';
import { toCents, toDollars } from './pricing';
import { renderTemplate } from './templates';
import { sendEmail } from './email';
import type { ValidatedPayment } from './tender';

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

/** Store setting: amounts (cents) offered as one-tap buttons when selling a card. */
export const giftCardPresetsSchema = z.object({
  giftCardPresetsCents: z.array(z.number().int().min(1).max(GIFT_CARD_MAX_CENTS)).max(8).optional(),
});

/** Store setting: most a gift card may cover on one sale rung up offline, in cents; 0 or absent means none. */
export const offlineGiftCardCapSchema = z.object({
  offlineGiftCardCapCents: z.number().int().min(0).max(GIFT_CARD_MAX_CENTS).optional(),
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
export function actorOf(req: Pick<AuthRequest, 'user'>): string | null {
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

/**
 * Resolves a code typed or scanned by a caller, under the lockout in `giftCardLockout.ts`: a locked
 * caller gets a 429 before the code is even looked at, and a bad check character or unknown hash
 * counts as a failure. Lookup and checkout both come through here.
 */
export async function resolveForUse(code: string, keys: string[]): Promise<GiftCard> {
  await requireOn();
  assertNotLocked(keys);
  try {
    return await findByCode(code);
  } catch (error) {
    if (error instanceof ValidationError || error instanceof NotFoundError) recordFailure(keys);
    throw error;
  }
}

async function cardIdFor(payment: ValidatedPayment, keys: string[]): Promise<string> {
  // A single-tender sale ("paymentMethod": "gift_card") skips validateTender, so check here too.
  if (!payment.reference) throw new ValidationError('A gift card payment needs its code');
  return (await resolveForUse(payment.reference, keys)).id;
}

/**
 * Swaps each gift card payment's code for the card's id, so the payment row (and anything built from
 * it) carries a reference and never the code. Redemption itself happens later, inside the order
 * transaction; nothing is spent here.
 */
export async function bindGiftCardPayments(payments: ValidatedPayment[], keys: string[]): Promise<ValidatedPayment[]> {
  const bound: ValidatedPayment[] = [];
  for (const payment of payments) {
    bound.push(payment.method === 'gift_card' ? { ...payment, reference: await cardIdFor(payment, keys) } : payment);
  }
  return bound;
}

/**
 * How much of `remainingCents` a gift card can settle out of band, for the card terminal to charge
 * only the rest. Reads the balance; writes nothing, so the card is redeemed exactly once, by the
 * order that follows the charge.
 */
export async function giftCardShare(
  code: string,
  remainingCents: number,
  keys: string[]
): Promise<{ cardId: string; last4: string; cents: number }> {
  const card = await resolveForUse(code, keys);
  if (card.status !== 'active' || (card.expiresAt !== null && card.expiresAt <= Date.now())) {
    throw new ValidationError('That gift card cannot be used');
  }
  return { cardId: card.id, last4: card.last4, cents: Math.min(card.balanceCents, remainingCents) };
}

export interface GiftCardSaleInput {
  codeHash: string;
  last4: string;
  amountCents: number;
  expiresAt: number | null;
  actorId: string | null;
}

/**
 * Codes and ledger inputs for cards sold in an order. The plaintext codes go only to the caller's
 * response; the adapter gets hashes. Index i of both arrays is the same card.
 */
export async function prepareSales(
  req: AuthRequest,
  amountsCents: number[]
): Promise<{ codes: string[]; sales: GiftCardSaleInput[] }> {
  if (amountsCents.length === 0) return { codes: [], sales: [] };
  const months = await requireOn();
  const expiresAt = months === null ? null : addMonths(Date.now(), months);
  const codes = amountsCents.map(() => generateCode());
  return {
    codes: codes.map(formatCode),
    sales: codes.map((code, i) => ({
      codeHash: hashCode(code),
      last4: code.slice(-4),
      amountCents: parseAmount(amountsCents[i]),
      expiresAt,
      actorId: actorOf(req),
    })),
  };
}

/** Puts a refund (dollars) back on the gift cards the order was paid with; returns what went where. */
export async function refundToCards(req: AuthRequest, orderId: string, amount: number) {
  await requireOn();
  const parts = await db
    .getAdapter()
    .refundToGiftCards(orderId, toCents(amount), actorOf(req), Date.now());
  for (const part of parts) {
    await audit(req, {
      action: 'update',
      entity: 'gift_card',
      entityId: part.cardId,
      after: { last4: part.last4, refundedCents: part.amountCents, orderId },
    });
  }
  return parts.map((part) => ({ ...part, amount: toDollars(part.amountCents) }));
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

/**
 * Emails each sold card's code. The code is the point of the message, so it is in the body, but it
 * is never persisted: the message log keeps no body, and `sensitive` keeps the console adapter from
 * writing it to the server log. Best effort; a failed email must not fail a paid sale.
 */
export async function emailGiftCards(
  to: string,
  cards: Array<{ code: string; amountCents: number }>
): Promise<void> {
  for (const card of cards) {
    try {
      const rendered = await renderTemplate('gift_card', 'email', {
        code: card.code,
        amount: `$${(card.amountCents / 100).toFixed(2)}`,
        recipientName: 'there',
      });
      if (!rendered.enabled) return;
      await sendEmail({ to, subject: rendered.subject, template: 'gift_card', text: rendered.text, html: rendered.html, sensitive: true });
    } catch {
      // A template lookup failure is not worth failing a paid sale; sendEmail itself never throws.
    }
  }
}

/** Cents in, dollars out, like the other reports. */
export function liabilityToDollars(c: GiftCardLiabilityCents) {
  return {
    outstanding: toDollars(c.outstandingCents),
    issued: toDollars(c.issuedCents),
    reloaded: toDollars(c.reloadedCents),
    redeemed: toDollars(c.redeemedCents),
    voided: toDollars(c.voidedCents),
    expired: toDollars(c.expiredCents),
    adjusted: toDollars(c.adjustedCents),
  };
}

/** Admin list: a page of cards, newest first, with balances. Never a code or hash. */
export async function listCards(limit: number, offset: number) {
  return db.getAdapter().listGiftCards(limit, offset);
}

/** Admin history: one card's ledger rows, newest first. */
export async function history(cardId: string) {
  const adapter = db.getAdapter();
  if (!(await adapter.getGiftCard(cardId))) throw new NotFoundError('Gift card');
  return adapter.getGiftCardHistory(cardId);
}
