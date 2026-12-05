import { describe, it, expect, beforeEach } from 'vitest';
import {
  GIFT_CARD_FAILURE_WINDOW_MS,
  GIFT_CARD_LOCKOUT_MS,
  GiftCardLockedError,
  assertNotLocked,
  lockoutKeys,
  recordFailure,
  resetGiftCardLockouts,
} from '../giftCardLockout';

const T0 = 1_700_000_000_000;
const keys = lockoutKeys('reg-1', '10.0.0.1');

beforeEach(() => {
  resetGiftCardLockouts();
});

describe('gift card lockout', () => {
  it('keys by register and IP, skipping a part that is unknown', () => {
    expect(keys).toEqual(['register:reg-1', 'ip:10.0.0.1']);
    expect(lockoutKeys(null, undefined)).toEqual([]);
  });

  it('allows four bad codes and locks on the fifth, for fifteen minutes', () => {
    for (let i = 0; i < 4; i++) recordFailure(keys, T0 + i);
    expect(() => assertNotLocked(keys, T0 + 10)).not.toThrow();
    recordFailure(keys, T0 + 4);

    expect(() => assertNotLocked(keys, T0 + 5)).toThrow(GiftCardLockedError);
    try {
      assertNotLocked(keys, T0 + 5);
    } catch (error) {
      expect(error).toMatchObject({ statusCode: 429, code: 'GIFT_CARD_LOCKED' });
      expect((error as Error).message).toMatch(/Try again in 15 minute/);
    }
    expect(() => assertNotLocked(keys, T0 + 4 + GIFT_CARD_LOCKOUT_MS - 1)).toThrow(GiftCardLockedError);
    expect(() => assertNotLocked(keys, T0 + 4 + GIFT_CARD_LOCKOUT_MS)).not.toThrow();
  });

  it('counts only failures inside the window', () => {
    for (let i = 0; i < 4; i++) recordFailure(keys, T0 + i);
    recordFailure(keys, T0 + GIFT_CARD_FAILURE_WINDOW_MS + 10);
    expect(() => assertNotLocked(keys, T0 + GIFT_CARD_FAILURE_WINDOW_MS + 11)).not.toThrow();
  });

  it('locks the IP even when the register changes, and the register even when the IP changes', () => {
    for (let i = 0; i < 5; i++) recordFailure(keys, T0 + i);
    expect(() => assertNotLocked(lockoutKeys('reg-2', '10.0.0.1'), T0 + 10)).toThrow(GiftCardLockedError);
    expect(() => assertNotLocked(lockoutKeys('reg-1', '10.0.0.9'), T0 + 10)).toThrow(GiftCardLockedError);
    expect(() => assertNotLocked(lockoutKeys('reg-2', '10.0.0.9'), T0 + 10)).not.toThrow();
  });

  it('sweeps expired callers once too many are tracked', () => {
    for (let i = 0; i < 10_001; i++) recordFailure([`ip:${i}`], T0);
    recordFailure(['ip:fresh'], T0 + 2 * GIFT_CARD_FAILURE_WINDOW_MS);
    expect(() => assertNotLocked(['ip:5'], T0 + 2 * GIFT_CARD_FAILURE_WINDOW_MS)).not.toThrow();
  });
});
