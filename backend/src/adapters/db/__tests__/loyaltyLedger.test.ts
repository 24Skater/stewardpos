import { describe, it, expect } from 'vitest';
import {
  loyaltyEventFor,
  loyaltyEventPayload,
  parseTiers,
  planLoyaltyChange,
  tierFor,
  toLoyaltyAccount,
  toLoyaltyOrderTxn,
  toLoyaltyProgram,
} from '../loyaltyLedger';

const TIERS = [
  { name: 'Silver', minPoints: 500, multiplier: 1.25 },
  { name: 'Gold', minPoints: 1000, multiplier: 2 },
];

describe('tierFor and parseTiers', () => {
  it('picks the highest tier reached, or none', () => {
    expect(tierFor(TIERS, 100)).toBeNull();
    expect(tierFor(TIERS, 500)?.name).toBe('Silver');
    expect(tierFor(TIERS, 5000)?.name).toBe('Gold');
    expect(tierFor([...TIERS].reverse(), 1000)?.name).toBe('Gold');
  });

  it('parses JSON text or arrays and drops junk', () => {
    expect(parseTiers(JSON.stringify(TIERS))).toEqual(TIERS);
    expect(parseTiers(TIERS)).toEqual(TIERS);
    expect(parseTiers([{ name: 'X', minPoints: '10' }, { nope: 1 }, null])).toEqual([{ name: 'X', minPoints: 10, multiplier: 1 }]);
    expect(parseTiers('not json')).toEqual([]);
    expect(parseTiers({})).toEqual([]);
    expect(parseTiers(null)).toEqual([]);
  });
});

describe('planLoyaltyChange', () => {
  const program = { tiers: TIERS };

  it('adds an earn to balance and lifetime and updates the tier', () => {
    expect(planLoyaltyChange(program, { points: 450, lifetimePoints: 450 }, { type: 'earn', points: 100 })).toEqual({
      points: 550, lifetimePoints: 550, tier: 'Silver',
    });
  });

  it('lowers the balance but not lifetime on redeem, expire and adjust', () => {
    for (const type of ['redeem', 'expire', 'adjust'] as const) {
      expect(planLoyaltyChange(program, { points: 600, lifetimePoints: 600 }, { type, points: -100 })).toEqual({
        points: 500, lifetimePoints: 600, tier: 'Silver',
      });
    }
  });

  it('refuses to go below zero', () => {
    expect(() => planLoyaltyChange(program, { points: 50, lifetimePoints: 50 }, { type: 'redeem', points: -51 })).toThrow('Not enough');
    expect(planLoyaltyChange(program, { points: 50, lifetimePoints: 50 }, { type: 'redeem', points: -50 }).points).toBe(0);
  });

  it('refuses zero, fractions and the wrong sign', () => {
    const cur = { points: 100, lifetimePoints: 100 };
    expect(() => planLoyaltyChange(program, cur, { type: 'earn', points: 0 })).toThrow('non-zero');
    expect(() => planLoyaltyChange(program, cur, { type: 'earn', points: 1.5 })).toThrow('non-zero');
    expect(() => planLoyaltyChange(program, cur, { type: 'earn', points: -5 })).toThrow('wrong sign');
    expect(() => planLoyaltyChange(program, cur, { type: 'redeem', points: 5 })).toThrow('wrong sign');
  });

  it('is standard below the first tier', () => {
    expect(planLoyaltyChange(program, { points: 0, lifetimePoints: 0 }, { type: 'earn', points: 10 }).tier).toBe('standard');
  });
});

describe('row mappers and events', () => {
  it('maps a pg-style program row (strings, boolean) and a sqlite one (numbers, 0/1)', () => {
    const pg = { id: 'p', name: 'N', description: null, points_per_dollar: '1.50', points_redemption_rate: '100.00', min_points_redemption: 100, tiers: TIERS, is_active: true };
    expect(toLoyaltyProgram(pg)).toMatchObject({ pointsPerDollar: 1.5, pointsRedemptionRate: 100, isActive: true, tiers: TIERS });
    expect(toLoyaltyProgram({ ...pg, tiers: JSON.stringify(TIERS), is_active: 0 })).toMatchObject({ isActive: false, tiers: TIERS });
  });

  it('maps accounts and order transactions', () => {
    expect(toLoyaltyAccount({ customer_id: 'c', program_id: 'p', current_points: '10', lifetime_points: 20, current_tier: null, last_earn_ms: null }))
      .toEqual({ customerId: 'c', programId: 'p', points: 10, lifetimePoints: 20, tier: 'standard', lastEarnAt: null });
    expect(toLoyaltyAccount({ customer_id: 'c', program_id: 'p', current_points: 1, lifetime_points: 1, current_tier: 'Gold', last_earn_ms: '5' }).lastEarnAt).toBe(5);
    expect(toLoyaltyOrderTxn({ customer_id: 'c', transaction_type: 'earn', points: '5', description: undefined }))
      .toEqual({ customerId: 'c', type: 'earn', points: 5, description: null });
  });

  it('raises events for earn and redeem only, with positive points and no money beyond the discount', () => {
    expect(loyaltyEventFor('earn')).toBe('loyalty.earned');
    expect(loyaltyEventFor('redeem')).toBe('loyalty.redeemed');
    expect(loyaltyEventFor('adjust')).toBeNull();
    expect(loyaltyEventFor('expire')).toBeNull();
    expect(loyaltyEventPayload({ customerId: 'c', type: 'redeem', points: -200, orderId: 'o', discountCents: 200 }, { programId: 'p', points: 5, lifetimePoints: 9, tier: 'Gold' }))
      .toEqual({ customerId: 'c', orderId: 'o', points: 200, discountCents: 200, balance: 5, tier: 'Gold' });
    expect(loyaltyEventPayload({ customerId: 'c', type: 'earn', points: 3 }, { programId: 'p', points: 3, lifetimePoints: 3, tier: 'standard' }))
      .toMatchObject({ orderId: null, discountCents: null });
  });
});
