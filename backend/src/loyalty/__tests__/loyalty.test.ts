import { describe, it, expect, vi, beforeEach } from 'vitest';
import { planLoyaltyChange, type LoyaltyPointsChange, type LoyaltyProgram } from '../../adapters/db/loyaltyLedger';

const adapter = {
  getSettings: vi.fn(),
  getLoyaltyProgram: vi.fn(),
  getLoyaltyAccount: vi.fn(),
  applyLoyaltyPoints: vi.fn(),
  getLoyaltyOrderTransactions: vi.fn(),
  getExternalLoyaltyId: vi.fn(),
  getCustomerById: vi.fn(),
  getOrderById: vi.fn(),
  logDiscountUsage: vi.fn(),
  listIdleLoyaltyAccounts: vi.fn(),
};
vi.mock('../../services/database', () => ({ default: { getAdapter: () => adapter } }));

const loyalty = await import('../index');
const { InternalLoyalty } = await import('../InternalLoyalty');
const { ExternalLoyalty } = await import('../ExternalLoyalty');
const { OffLoyalty } = await import('../OffLoyalty');

const PROGRAM: LoyaltyProgram = {
  id: 'prog-1',
  name: 'Points',
  description: null,
  pointsPerDollar: 1,
  pointsRedemptionRate: 100, // 100 points = $1
  minPointsRedemption: 100,
  tiers: [{ name: 'Gold', minPoints: 1000, multiplier: 2 }],
  isActive: true,
};

/** A one-customer ledger that applies the same rules the adapters do. */
function useLedger(opts: { points?: number; lifetime?: number; tier?: string } = {}) {
  const state = { points: opts.points ?? 0, lifetime: opts.lifetime ?? 0, tier: opts.tier ?? 'standard' };
  const txns: Array<{ customerId: string; type: string; points: number; description: string | null; orderId?: string | null }> = [];
  adapter.getLoyaltyProgram.mockResolvedValue(PROGRAM);
  adapter.getCustomerById.mockResolvedValue({ id: 'cust-1' });
  adapter.getLoyaltyAccount.mockImplementation(async () => ({
    customerId: 'cust-1', programId: 'prog-1', points: state.points, lifetimePoints: state.lifetime, tier: state.tier, lastEarnAt: null,
  }));
  adapter.applyLoyaltyPoints.mockImplementation(async (change: LoyaltyPointsChange) => {
    const next = planLoyaltyChange(PROGRAM, { points: state.points, lifetimePoints: state.lifetime }, change);
    state.points = next.points;
    state.lifetime = next.lifetimePoints;
    state.tier = next.tier;
    txns.push({ customerId: change.customerId, type: change.type, points: change.points, description: change.description ?? null, orderId: change.orderId });
    return { programId: 'prog-1', points: next.points, lifetimePoints: next.lifetimePoints, tier: next.tier };
  });
  adapter.getLoyaltyOrderTransactions.mockImplementation(async (orderId: string) =>
    txns.filter((t) => t.orderId === orderId).map((t) => ({ customerId: t.customerId, type: t.type, points: t.points, description: t.description }))
  );
  return { state, txns };
}

beforeEach(() => {
  Object.values(adapter).forEach((fn) => fn.mockReset());
  adapter.logDiscountUsage.mockResolvedValue({});
});

describe('InternalLoyalty earn', () => {
  it('earns points per dollar of net sales, rounding down', async () => {
    const { state } = useLedger();
    const points = await new InternalLoyalty(adapter as never).earn({ orderId: 'o1', customerId: 'cust-1', netSalesCents: 1999 });
    expect(points).toBe(19);
    expect(state.points).toBe(19);
  });

  it('applies the tier multiplier of the customer current tier', async () => {
    useLedger({ points: 1000, lifetime: 1000, tier: 'Gold' });
    expect(await new InternalLoyalty(adapter as never).earn({ orderId: 'o1', customerId: 'cust-1', netSalesCents: 1000 })).toBe(20);
  });

  it('moves the customer up a tier once lifetime points reach the threshold', async () => {
    const { state } = useLedger({ points: 990, lifetime: 990 });
    await new InternalLoyalty(adapter as never).earn({ orderId: 'o1', customerId: 'cust-1', netSalesCents: 1000 });
    expect(state.tier).toBe('Gold');
  });

  it('earns nothing on a sale with no net sales, a fraction of a point, or no program', async () => {
    useLedger();
    const port = new InternalLoyalty(adapter as never);
    expect(await port.earn({ orderId: 'o1', customerId: 'cust-1', netSalesCents: 0 })).toBe(0);
    expect(await port.earn({ orderId: 'o2', customerId: 'cust-1', netSalesCents: 99 })).toBe(0);
    adapter.getLoyaltyProgram.mockResolvedValue(null);
    expect(await port.earn({ orderId: 'o3', customerId: 'cust-1', netSalesCents: 5000 })).toBe(0);
    expect(adapter.applyLoyaltyPoints).not.toHaveBeenCalled();
  });

  it('earns once per order', async () => {
    const { state } = useLedger();
    const port = new InternalLoyalty(adapter as never);
    await port.earn({ orderId: 'o1', customerId: 'cust-1', netSalesCents: 1000 });
    expect(await port.earn({ orderId: 'o1', customerId: 'cust-1', netSalesCents: 1000 })).toBe(0);
    expect(state.points).toBe(10);
  });
});

describe('InternalLoyalty redeem', () => {
  it('turns points into cents at the program rate and debits them', async () => {
    const { state, txns } = useLedger({ points: 450 });
    const cents = await new InternalLoyalty(adapter as never).redeem('cust-1', 250, { orderId: 'o1' });
    expect(cents).toBe(250);
    expect(state.points).toBe(200);
    expect(txns[0]).toMatchObject({ type: 'redeem', points: -250 });
  });

  it('quotes without writing', async () => {
    useLedger({ points: 500 });
    expect(await new InternalLoyalty(adapter as never).quote('cust-1', 300)).toBe(300);
    expect(adapter.applyLoyaltyPoints).not.toHaveBeenCalled();
  });

  it('cannot exceed the balance', async () => {
    useLedger({ points: 200 });
    await expect(new InternalLoyalty(adapter as never).redeem('cust-1', 300, { orderId: 'o1' })).rejects.toThrow('Not enough loyalty points');
    expect(adapter.applyLoyaltyPoints).not.toHaveBeenCalled();
  });

  it('refuses below the minimum, non-integers, unknown customers and a missing program', async () => {
    useLedger({ points: 5000 });
    const port = new InternalLoyalty(adapter as never);
    await expect(port.quote('cust-1', 50)).rejects.toThrow('minimum redemption');
    await expect(port.quote('cust-1', 1.5)).rejects.toThrow('whole number');
    adapter.getCustomerById.mockResolvedValue(null);
    await expect(port.quote('cust-1', 200)).rejects.toThrow('Customer not found');
    adapter.getCustomerById.mockResolvedValue({ id: 'cust-1' });
    adapter.getLoyaltyProgram.mockResolvedValue(null);
    await expect(port.quote('cust-1', 200)).rejects.toThrow('No loyalty program');
  });

  it('refuses a program with no usable redemption rate', async () => {
    useLedger({ points: 5000 });
    adapter.getLoyaltyProgram.mockResolvedValue({ ...PROGRAM, pointsRedemptionRate: 0 });
    await expect(new InternalLoyalty(adapter as never).quote('cust-1', 200)).rejects.toThrow('redemption rate');
    adapter.getLoyaltyProgram.mockResolvedValue({ ...PROGRAM, pointsRedemptionRate: 1_000_000, minPointsRedemption: 1 });
    await expect(new InternalLoyalty(adapter as never).quote('cust-1', 200)).rejects.toThrow('not worth a cent');
  });

  it('treats a customer with no account as a zero balance', async () => {
    useLedger();
    adapter.getLoyaltyAccount.mockResolvedValue(null);
    await expect(new InternalLoyalty(adapter as never).quote('cust-1', 200)).rejects.toThrow('Not enough');
  });
});

describe('InternalLoyalty reverse', () => {
  async function soldAndEarned(netSalesCents = 10_000) {
    const ledger = useLedger();
    const port = new InternalLoyalty(adapter as never);
    await port.earn({ orderId: 'o1', customerId: 'cust-1', netSalesCents });
    return { ...ledger, port };
  }

  it('takes back earned points in proportion to the refund', async () => {
    const { port, state } = await soldAndEarned(); // 100 points on a $110 order
    const taken = await port.reverse({ orderId: 'o1', refundCents: 5_500, orderTotalCents: 11_000, refundId: 'r1' });
    expect(taken).toBe(50);
    expect(state.points).toBe(50);
  });

  it('never reverses more than was earned, across several refunds', async () => {
    const { port, state } = await soldAndEarned();
    await port.reverse({ orderId: 'o1', refundCents: 8_000, orderTotalCents: 10_000, refundId: 'r1' });
    const second = await port.reverse({ orderId: 'o1', refundCents: 8_000, orderTotalCents: 10_000, refundId: 'r2' });
    expect(second).toBe(20);
    expect(state.points).toBe(0);
  });

  it('is idempotent per refund', async () => {
    const { port, state } = await soldAndEarned();
    await port.reverse({ orderId: 'o1', refundCents: 5_000, orderTotalCents: 10_000, refundId: 'r1' });
    expect(await port.reverse({ orderId: 'o1', refundCents: 5_000, orderTotalCents: 10_000, refundId: 'r1' })).toBe(0);
    expect(state.points).toBe(50);
  });

  it('does not take points the customer already spent', async () => {
    const { port, state } = await soldAndEarned();
    state.points = 30;
    expect(await port.reverse({ orderId: 'o1', refundCents: 10_000, orderTotalCents: 10_000, refundId: 'r1' })).toBe(30);
    expect(state.points).toBe(0);
  });

  it('does nothing for an order that earned nothing or a zero refund', async () => {
    useLedger();
    const port = new InternalLoyalty(adapter as never);
    expect(await port.reverse({ orderId: 'none', refundCents: 500, orderTotalCents: 1000, refundId: 'r1' })).toBe(0);
    expect(await port.reverse({ orderId: 'none', refundCents: 0, orderTotalCents: 1000, refundId: 'r2' })).toBe(0);
    expect(adapter.applyLoyaltyPoints).not.toHaveBeenCalled();
  });
});

describe('InternalLoyalty lookup', () => {
  it('reports balance, tier and the redemption rate', async () => {
    useLedger({ points: 300, lifetime: 1200, tier: 'Gold' });
    expect(await new InternalLoyalty(adapter as never).lookup('cust-1')).toEqual({
      mode: 'internal', enabled: true, points: 300, lifetimePoints: 1200, tier: 'Gold',
      redemptionRate: 100, minPointsRedemption: 100, externalId: null,
    });
  });

  it('is a zero standard account for a customer who never earned, and disabled without a program', async () => {
    useLedger();
    adapter.getLoyaltyAccount.mockResolvedValue(null);
    expect(await new InternalLoyalty(adapter as never).lookup('cust-1')).toMatchObject({ enabled: true, points: 0, tier: 'standard' });
    adapter.getLoyaltyProgram.mockResolvedValue(null);
    expect(await new InternalLoyalty(adapter as never).lookup('cust-1')).toMatchObject({ mode: 'internal', enabled: false });
  });
});

describe('off and external modes', () => {
  it('never write points, and refuse to redeem', async () => {
    for (const port of [new OffLoyalty(), new ExternalLoyalty(adapter as never)]) {
      expect(await port.earn()).toBe(0);
      expect(await port.reverse()).toBe(0);
      await expect(port.redeem()).rejects.toThrow();
      await expect(port.quote()).rejects.toThrow();
    }
    expect(adapter.applyLoyaltyPoints).not.toHaveBeenCalled();
  });

  it('external lookup returns the stored external id and nothing else', async () => {
    adapter.getExternalLoyaltyId.mockResolvedValue('ext-42');
    expect(await new ExternalLoyalty(adapter as never).lookup('cust-1')).toMatchObject({ mode: 'external', enabled: false, externalId: 'ext-42', points: 0 });
    expect(await new OffLoyalty().lookup()).toMatchObject({ mode: 'off', enabled: false });
  });
});

describe('loyaltyFor', () => {
  it('is off unless the feature is on and a provider is chosen', () => {
    expect(loyalty.loyaltyFor(null, adapter as never).mode).toBe('off');
    expect(loyalty.loyaltyFor({ providers: { loyalty: 'internal' } }, adapter as never).mode).toBe('off');
    expect(loyalty.loyaltyFor({ features: { loyalty: true } }, adapter as never).mode).toBe('off');
    expect(loyalty.loyaltyFor({ features: { loyalty: true }, providers: { loyalty: 'internal' } }, adapter as never).mode).toBe('internal');
    expect(loyalty.loyaltyFor({ features: { loyalty: true }, providers: { loyalty: { provider: 'external' } } }, adapter as never).mode).toBe('external');
    expect(loyalty.loyaltyFor({ features: { loyalty: true }, providers: { loyalty: 'square' } }, adapter as never).mode).toBe('off');
  });
});

describe('settleLoyaltySale', () => {
  const ON = { features: { loyalty: true }, providers: { loyalty: 'internal' } };
  const sale = { orderId: 'o1', request: { customerId: 'cust-1', redeemPoints: 200 }, discountCents: 200, netSalesCents: 4000, actorId: 'u1' };

  it('logs the loyalty discount and earns on the net sale, without debiting (createOrder already did)', async () => {
    adapter.getSettings.mockResolvedValue(ON);
    const { state, txns } = useLedger({ points: 500 });
    expect(await loyalty.settleLoyaltySale(sale)).toEqual({ earned: 40 });
    expect(txns.map((t) => t.type)).toEqual(['earn']);
    expect(state.points).toBe(540);
    expect(adapter.logDiscountUsage).toHaveBeenCalledWith(expect.objectContaining({ orderId: 'o1', discountSource: 'loyalty', discountAmount: 2 }));
  });

  it('earns without logging a discount when no points were spent', async () => {
    adapter.getSettings.mockResolvedValue(ON);
    useLedger();
    expect(await loyalty.settleLoyaltySale({ ...sale, request: { customerId: 'cust-1' }, discountCents: 0 })).toEqual({ earned: 40 });
    expect(adapter.logDiscountUsage).not.toHaveBeenCalled();
  });

  it('writes nothing in off mode', async () => {
    adapter.getSettings.mockResolvedValue({});
    expect(await loyalty.settleLoyaltySale({ ...sale, request: { customerId: 'cust-1' }, discountCents: 0 })).toEqual({ earned: 0 });
    expect(adapter.applyLoyaltyPoints).not.toHaveBeenCalled();
  });

  it('does not throw when logging the discount fails, and still earns', async () => {
    adapter.getSettings.mockResolvedValue(ON);
    useLedger();
    adapter.logDiscountUsage.mockRejectedValue(new Error('db down'));
    expect(await loyalty.settleLoyaltySale(sale)).toEqual({ earned: 40 });
  });

  it('does not throw when earning fails', async () => {
    adapter.getSettings.mockResolvedValue(ON);
    useLedger();
    adapter.applyLoyaltyPoints.mockRejectedValue(new Error('db down'));
    expect(await loyalty.settleLoyaltySale({ ...sale, request: { customerId: 'cust-1' }, discountCents: 0 })).toEqual({ earned: 0 });
  });
});

describe('reverseLoyaltyForRefund', () => {
  const refund = { orderId: 'o1', refundId: 'r1', refundCents: 5000 };

  it('does nothing in off mode or for a missing order, without reading the order when off', async () => {
    adapter.getSettings.mockResolvedValue({});
    expect(await loyalty.reverseLoyaltyForRefund(refund)).toBe(0);
    expect(adapter.getOrderById).not.toHaveBeenCalled();
    adapter.getSettings.mockResolvedValue({ features: { loyalty: true }, providers: { loyalty: 'internal' } });
    adapter.getOrderById.mockResolvedValue(null);
    expect(await loyalty.reverseLoyaltyForRefund(refund)).toBe(0);
  });

  it('reverses through the current port, against the order total from the database', async () => {
    adapter.getSettings.mockResolvedValue({ features: { loyalty: true }, providers: { loyalty: 'internal' } });
    adapter.getOrderById.mockResolvedValue({ id: 'o1', total: 100 });
    useLedger();
    await new InternalLoyalty(adapter as never).earn({ orderId: 'o1', customerId: 'cust-1', netSalesCents: 10_000 });
    expect(await loyalty.reverseLoyaltyForRefund(refund)).toBe(50);
  });

  it('swallows a failure so the refund still completes', async () => {
    adapter.getSettings.mockRejectedValue(new Error('db down'));
    expect(await loyalty.reverseLoyaltyForRefund(refund)).toBe(0);
  });
});

describe('expireLoyaltyPoints', () => {
  const NOW = Date.UTC(2026, 5, 15);
  const ON = { features: { loyalty: true }, providers: { loyalty: 'internal' }, config: { loyaltyPointsExpireMonths: 12 } };

  it('expires the balance of accounts idle past the cutoff', async () => {
    adapter.getSettings.mockResolvedValue(ON);
    adapter.listIdleLoyaltyAccounts.mockResolvedValue([{ customerId: 'c1', points: 70 }, { customerId: 'c2', points: 5 }]);
    adapter.applyLoyaltyPoints.mockResolvedValue({});
    expect(await loyalty.expireLoyaltyPoints(NOW)).toBe(2);
    expect(adapter.listIdleLoyaltyAccounts).toHaveBeenCalledWith(Date.UTC(2025, 5, 15));
    expect(adapter.applyLoyaltyPoints).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'c1', type: 'expire', points: -70 }));
  });

  it('does nothing when no expiry is set, or the provider is not internal', async () => {
    adapter.getSettings.mockResolvedValue({ ...ON, config: {} });
    expect(await loyalty.expireLoyaltyPoints(NOW)).toBe(0);
    adapter.getSettings.mockResolvedValue({ ...ON, providers: { loyalty: 'external' } });
    expect(await loyalty.expireLoyaltyPoints(NOW)).toBe(0);
    expect(adapter.listIdleLoyaltyAccounts).not.toHaveBeenCalled();
  });

  it('carries on past an account that cannot be expired', async () => {
    adapter.getSettings.mockResolvedValue(ON);
    adapter.listIdleLoyaltyAccounts.mockResolvedValue([{ customerId: 'c1', points: 70 }, { customerId: 'c2', points: 5 }]);
    adapter.applyLoyaltyPoints.mockRejectedValueOnce(new Error('raced')).mockResolvedValueOnce({});
    expect(await loyalty.expireLoyaltyPoints(NOW)).toBe(1);
  });
});

describe('config and request schemas', () => {
  it('validate months and refuse unknown request keys', () => {
    expect(loyalty.loyaltyConfigSchema.safeParse({ loyaltyPointsExpireMonths: 12 }).success).toBe(true);
    expect(loyalty.loyaltyConfigSchema.safeParse({ loyaltyPointsExpireMonths: null }).success).toBe(true);
    expect(loyalty.loyaltyConfigSchema.safeParse({ loyaltyPointsExpireMonths: 0 }).success).toBe(false);
    expect(loyalty.loyaltyRequestSchema.safeParse({ customerId: 'c', redeemPoints: 10 }).success).toBe(true);
    expect(loyalty.loyaltyRequestSchema.safeParse({ customerId: 'c', discountCents: 10 }).success).toBe(false);
    expect(loyalty.loyaltyRequestSchema.safeParse({ customerId: 'c', redeemPoints: 0 }).success).toBe(false);
  });
});
