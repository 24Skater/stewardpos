import { ConflictError, ValidationError } from '../../utils/errors';

/**
 * Gift-card rules both adapters apply while they hold the card's row lock. Pure, so the Postgres
 * and SQLite adapters cannot disagree about what is refused. A card's balance is always the sum
 * of its ledger; nothing here (or anywhere) stores one.
 */

export type GiftCardStatus = 'active' | 'void' | 'expired';
/** Signed amounts: issue/reload positive, redeem/void/expire negative, adjust either. */
export type GiftCardLedgerKind = 'issue' | 'reload' | 'redeem' | 'void' | 'expire' | 'adjust';

/** The card row, without money. */
export interface GiftCardRef {
  id: string;
  last4: string;
  status: GiftCardStatus;
  /** Epoch milliseconds; null means never expires. */
  expiresAt: number | null;
}

export interface GiftCard extends GiftCardRef {
  /** Sum of the ledger, in cents. */
  balanceCents: number;
  createdAt: number;
}

export interface NewGiftCard {
  codeHash: string;
  last4: string;
  amountCents: number;
  expiresAt: number | null;
  actorId: string | null;
}

export interface GiftCardRedemption {
  cardId: string;
  amountCents: number;
  orderId: string | null;
  actorId: string | null;
  /** The caller's clock, so expiry is decided by one reading and is testable. */
  nowMs: number;
}

/** What the `gift_card.*` events carry. Never the code. */
export function giftCardEventPayload(card: GiftCard, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: card.id, last4: card.last4, balanceCents: card.balanceCents, ...extra };
}

export function assertPositiveCents(cents: number): void {
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    throw new ValidationError('Amount must be a whole number of cents greater than zero');
  }
}

/** A card that is void, expired, or past its expiry date cannot be spent or reloaded. */
export function assertSpendable(card: GiftCardRef, nowMs: number): void {
  if (card.status !== 'active') throw new ConflictError(`This gift card is ${card.status}`, 'GIFT_CARD_NOT_ACTIVE');
  if (card.expiresAt !== null && card.expiresAt <= nowMs) {
    throw new ConflictError('This gift card has expired', 'GIFT_CARD_NOT_ACTIVE');
  }
}

/** Never lets a redemption take the ledger below zero. */
export function assertCovers(balanceCents: number, amountCents: number): void {
  if (amountCents > balanceCents) {
    throw new ValidationError('The gift card balance does not cover that amount');
  }
}
