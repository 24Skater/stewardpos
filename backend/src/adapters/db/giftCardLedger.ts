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

/**
 * Stands in for product_id and variant_id on the order line of a gift card sold in an order
 * (those columns are NOT NULL and have no foreign key). Adapters skip stock for it, reports skip
 * it, and returns refuse it.
 */
export const GIFT_CARD_LINE_ID = '00000000-0000-0000-0000-0000000000c1';

export interface NewGiftCard {
  codeHash: string;
  last4: string;
  amountCents: number;
  expiresAt: number | null;
  actorId: string | null;
  /** Set when the card is sold in an order: the `issue` ledger row then names that order. */
  orderId?: string | null;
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

/**
 * Splits a refund over the gift cards a sale was paid with, in the order given, each up to what it
 * paid that has not already been put back. Throws when the sale did not pay that much by gift card.
 */
export function allocateRefund(
  cards: Array<{ cardId: string; capacityCents: number }>,
  amountCents: number
): Array<{ cardId: string; amountCents: number }> {
  assertPositiveCents(amountCents);
  if (amountCents > cards.reduce((sum, card) => sum + card.capacityCents, 0)) {
    throw new ValidationError('That is more than was paid by gift card on this sale and not yet refunded to it');
  }
  const out: Array<{ cardId: string; amountCents: number }> = [];
  let left = amountCents;
  for (const card of cards) {
    const take = Math.min(card.capacityCents, left);
    if (take > 0) out.push({ cardId: card.cardId, amountCents: take });
    left -= take;
  }
  return out;
}

/** Never lets a redemption take the ledger below zero. */
export function assertCovers(balanceCents: number, amountCents: number): void {
  if (amountCents > balanceCents) {
    throw new ValidationError('The gift card balance does not cover that amount');
  }
}

/** Ledger totals in cents for a range: `outstanding` as of the range end, the rest within the range. */
export interface GiftCardLiabilityCents {
  outstandingCents: number;
  issuedCents: number;
  reloadedCents: number;
  redeemedCents: number;
  voidedCents: number;
  expiredCents: number;
  /** Signed: refunds put back on a card are positive. */
  adjustedCents: number;
}

export interface GiftCardLedgerEntry {
  id: string;
  kind: GiftCardLedgerKind;
  amountCents: number;
  orderId: string | null;
  createdAt: number;
}

/** Folds the per-kind sums (cents, ledger sign) into the report shape; shared so both adapters agree. */
export function liabilityFromSums(outstanding: number, byKind: Record<string, number>): GiftCardLiabilityCents {
  return {
    outstandingCents: outstanding,
    issuedCents: byKind.issue ?? 0,
    reloadedCents: byKind.reload ?? 0,
    redeemedCents: 0 - (byKind.redeem ?? 0),
    voidedCents: 0 - (byKind.void ?? 0),
    expiredCents: 0 - (byKind.expire ?? 0),
    adjustedCents: byKind.adjust ?? 0,
  };
}
