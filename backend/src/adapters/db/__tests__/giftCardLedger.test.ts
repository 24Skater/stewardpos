import { describe, it, expect } from 'vitest';
import { ConflictError, ValidationError } from '../../../utils/errors';
import { allocateRefund, assertCovers, assertPositiveCents, assertSpendable, giftCardEventPayload } from '../giftCardLedger';

const active = { id: 'c', last4: 'ABCD', status: 'active' as const, expiresAt: null };

describe('gift card ledger rules', () => {
  it('spends only from an active card that has not passed its date', () => {
    expect(() => assertSpendable(active, 1000)).not.toThrow();
    expect(() => assertSpendable({ ...active, expiresAt: 1001 }, 1000)).not.toThrow();
    expect(() => assertSpendable({ ...active, expiresAt: 1000 }, 1000)).toThrow(ConflictError);
    expect(() => assertSpendable({ ...active, status: 'void' }, 0)).toThrow('void');
    expect(() => assertSpendable({ ...active, status: 'expired' }, 0)).toThrow('expired');
  });

  it('refuses to go below zero, but allows spending the exact balance', () => {
    expect(() => assertCovers(500, 500)).not.toThrow();
    expect(() => assertCovers(500, 501)).toThrow(ValidationError);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2])('rejects %s cents', (cents) => {
    expect(() => assertPositiveCents(cents)).toThrow(ValidationError);
  });

  it('accepts whole positive cents and never puts a code in an event', () => {
    expect(() => assertPositiveCents(1)).not.toThrow();
    const payload = giftCardEventPayload({ ...active, balanceCents: 10, createdAt: 1 }, { amountCents: 5 });
    expect(payload).toEqual({ id: 'c', last4: 'ABCD', balanceCents: 10, amountCents: 5 });
  });
});

describe('allocateRefund', () => {
  const cards = [
    { cardId: 'a', capacityCents: 300 },
    { cardId: 'b', capacityCents: 500 },
  ];

  it('fills the cards in order, each up to what it paid', () => {
    expect(allocateRefund(cards, 200)).toEqual([{ cardId: 'a', amountCents: 200 }]);
    expect(allocateRefund(cards, 300)).toEqual([{ cardId: 'a', amountCents: 300 }]);
    expect(allocateRefund(cards, 650)).toEqual([
      { cardId: 'a', amountCents: 300 },
      { cardId: 'b', amountCents: 350 },
    ]);
  });

  it('skips a card with nothing left and refuses more than the sale paid by gift card', () => {
    expect(allocateRefund([{ cardId: 'a', capacityCents: 0 }, cards[1]], 100)).toEqual([{ cardId: 'b', amountCents: 100 }]);
    expect(() => allocateRefund(cards, 801)).toThrow(ValidationError);
    expect(() => allocateRefund([], 1)).toThrow(ValidationError);
    expect(() => allocateRefund(cards, 0)).toThrow(ValidationError);
  });
});
