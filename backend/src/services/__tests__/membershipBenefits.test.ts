import { describe, it, expect, vi, beforeEach } from 'vitest';

const getProductById = vi.fn();
const getSettings = vi.fn();
const listTaxClasses = vi.fn();
const listTaxRates = vi.fn();
const listSubscriptions = vi.fn();
const listBenefitUsage = vi.fn();

vi.mock('../database', () => ({
  default: { getAdapter: () => ({ getProductById, getSettings, listTaxClasses, listTaxRates, listSubscriptions, listBenefitUsage }) },
}));

const { priceCart } = await import('../cartPricing');
const { bindMembershipCredit } = await import('../membershipBenefits');

const actor = { mayGrantManualDiscount: false };
const CUSTOMER = '11111111-1111-4111-8111-111111111111';
const TEA = { id: 'p-tea', name: 'Tea', basePrice: 10, variants: [] };

const sub = (benefits: object, status = 'active') => ({
  id: 'sub-1', planName: 'Gold', status, currentPeriodStart: '2026-03-01', benefits,
});

beforeEach(() => {
  for (const fn of [getProductById, getSettings, listTaxClasses, listTaxRates, listSubscriptions, listBenefitUsage]) fn.mockReset();
  getProductById.mockResolvedValue(TEA);
  getSettings.mockResolvedValue({ taxRateDefault: 0.1 });
  listTaxClasses.mockResolvedValue([]);
  listTaxRates.mockResolvedValue([]);
  listBenefitUsage.mockResolvedValue([]);
  // The adapter filters by status; a non-active subscription is simply not returned.
  listSubscriptions.mockImplementation(async (f: { status?: string }) => (f.status === 'active' ? [sub({ discountBps: 1000 })] : []));
});

const cart = [{ productId: 'p-tea', quantity: 2 }];

describe('membership discount', () => {
  it('takes the percentage off before tax and records it as a membership discount', async () => {
    const priced = await priceCart(cart, [], actor, { customerId: CUSTOMER });
    // 20.00 less 10% = 18.00, tax 10% of 18.00 = 1.80
    expect(priced).toMatchObject({ subtotal: 20, discountTotal: 2, taxTotal: 1.8, total: 19.8 });
    expect(priced.appliedDiscounts).toEqual([expect.objectContaining({ source: 'membership', amount: 2, type: 'percentage', value: 10 })]);
    expect(listSubscriptions).toHaveBeenCalledWith({ customerId: CUSTOMER, status: 'active' });
  });

  it('gives nothing to a paused, cancelled or past due member', async () => {
    listSubscriptions.mockResolvedValue([]);
    const priced = await priceCart(cart, [], actor, { customerId: CUSTOMER });
    expect(priced).toMatchObject({ discountTotal: 0, total: 22 });
    expect(priced.appliedDiscounts).toEqual([]);
  });

  it('gives nothing without a customer or with a malformed id', async () => {
    expect((await priceCart(cart, [], actor, {})).discountTotal).toBe(0);
    expect((await priceCart(cart, [], actor, { customerId: 'not-an-id' })).discountTotal).toBe(0);
    expect(listSubscriptions).not.toHaveBeenCalled();
  });

  it('applies after another discount, on what is left', async () => {
    const priced = await priceCart(cart, [{ source: 'manual', type: 'fixed', value: 10 }], { mayGrantManualDiscount: true }, { customerId: CUSTOMER });
    // 20 - 10 manual = 10, then 10% = 1
    expect(priced.discountTotal).toBe(11);
  });
});

describe('membership free items', () => {
  const free = (perPeriod: number) => sub({ freeItems: [{ productId: 'p-tea', perPeriod }] });

  it('makes items free up to the per period limit, before tax', async () => {
    listSubscriptions.mockResolvedValue([free(1)]);
    const priced = await priceCart(cart, [], actor, { customerId: CUSTOMER });
    // one of two teas free: 10.00 off, 10.00 taxed at 10%
    expect(priced).toMatchObject({ discountTotal: 10, taxTotal: 1, total: 11 });
    expect(priced.membershipUse).toEqual([{ subscriptionId: 'sub-1', periodStart: '2026-03-01', productId: 'p-tea', qty: 1, limit: 1 }]);
  });

  it('counts what the period already used, and starts again in the next period', async () => {
    listSubscriptions.mockResolvedValue([free(2)]);
    listBenefitUsage.mockResolvedValue([{ productId: 'p-tea', qty: 2 }]);
    const used = await priceCart(cart, [], actor, { customerId: CUSTOMER });
    expect(used.discountTotal).toBe(0);
    expect(used.membershipUse).toEqual([]);

    // A new period reads a new (empty) usage for its own start date.
    listBenefitUsage.mockImplementation(async (_id: string, start: string) => (start === '2026-03-01' ? [{ productId: 'p-tea', qty: 2 }] : []));
    listSubscriptions.mockResolvedValue([{ ...free(2), currentPeriodStart: '2026-04-01' }]);
    const next = await priceCart(cart, [], actor, { customerId: CUSTOMER });
    expect(next.discountTotal).toBe(20);
    expect(next.membershipUse[0]).toMatchObject({ periodStart: '2026-04-01', qty: 2 });
  });

  it('takes free items first, then the percentage off the rest', async () => {
    listSubscriptions.mockResolvedValue([sub({ discountBps: 1000, freeItems: [{ productId: 'p-tea', perPeriod: 1 }] })]);
    const priced = await priceCart(cart, [], actor, { customerId: CUSTOMER });
    // 10.00 free, then 10% of the remaining 10.00
    expect(priced.discountTotal).toBe(11);
    expect(priced.appliedDiscounts.map((d) => d.source)).toEqual(['membership', 'membership']);
  });
});

describe('membership credit tender', () => {
  it('points the payment at the active subscription, ignoring any client reference', async () => {
    listSubscriptions.mockResolvedValue([sub({})]);
    const bound = await bindMembershipCredit([{ method: 'membership_credit', reference: 'other-sub' }, { method: 'cash' }], CUSTOMER);
    expect(bound[0].reference).toBe('sub-1');
    expect(bound[1]).toEqual({ method: 'cash' });
  });

  it('refuses credit without an active membership', async () => {
    listSubscriptions.mockResolvedValue([]);
    await expect(bindMembershipCredit([{ method: 'membership_credit' }], CUSTOMER)).rejects.toThrow(/active membership/);
    await expect(bindMembershipCredit([{ method: 'membership_credit' }], undefined)).rejects.toThrow(/active membership/);
  });

  it('leaves other tenders alone without looking anything up', async () => {
    const payments = [{ method: 'cash' }];
    expect(await bindMembershipCredit(payments, undefined)).toBe(payments);
  });
});
