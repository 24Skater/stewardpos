import { expect, it } from 'vitest';
import { describeSqlite, useFreshSqlite } from '../../adapters/db/__tests__/sqliteHarness';

/** Prepaid credit and free item usage against a real migrated SQLite database, through the adapter. */
describeSqlite('membership credit and usage', () => {
  const h = useFreshSqlite();

  async function arrange(benefits: object) {
    const customer = await h.adapter.createCustomer({ name: 'Ada', email: 'ada@example.com' });
    const plan = await h.adapter.createMembershipPlan({ name: 'Gold', priceCents: 5000, interval: 'month', benefits, active: true });
    const sub = await h.adapter.createSubscription({ customerId: String(customer.id), planId: plan.id, startDate: '2026-03-01' });
    return sub;
  }

  const renewal = (subscriptionId: string, periodStart: string, nextRenewalAt: string) => ({
    subscriptionId, periodStart, nextRenewalAt,
    invoice: {
      source: { kind: 'lines' as const, customerId: null, lines: [], subtotalCents: 5000, taxCents: 0, totalCents: 5000 },
      status: 'sent' as const, issueDate: periodStart, dueDate: periodStart, notes: null, actorId: null, nowMs: 1,
    },
  });

  const sale = (payments: unknown[], membershipUse: unknown[] = []) =>
    h.adapter.createOrder({
      items: [], subtotal: 30, discountTotal: 0, taxTotal: 0, total: 30, paymentMethod: 'Split',
      customerEmail: 'ada@example.com', payments, membershipUse,
    });

  it('grants the plan credit once per renewed period', async () => {
    const sub = await arrange({ prepaidCreditCents: 2500 });
    expect(await h.adapter.renewSubscription(renewal(sub.id, '2026-03-01', '2026-04-01'))).not.toBeNull();
    // A repeat of the same period grants nothing more.
    expect(await h.adapter.renewSubscription(renewal(sub.id, '2026-03-01', '2026-04-01'))).toBeNull();
    expect(await h.adapter.getMembershipCreditCents(sub.id)).toBe(2500);

    expect(await h.adapter.renewSubscription(renewal(sub.id, '2026-04-01', '2026-05-01'))).not.toBeNull();
    expect(await h.adapter.getMembershipCreditCents(sub.id)).toBe(5000);
  });

  it('grants nothing for a plan without credit', async () => {
    const sub = await arrange({ discountBps: 500 });
    await h.adapter.renewSubscription(renewal(sub.id, '2026-03-01', '2026-04-01'));
    expect(await h.adapter.getMembershipCreditCents(sub.id)).toBe(0);
  });

  it('spends credit as a tender and refuses to overdraw it', async () => {
    const sub = await arrange({ prepaidCreditCents: 2500 });
    await h.adapter.renewSubscription(renewal(sub.id, '2026-03-01', '2026-04-01'));

    await sale([{ method: 'membership_credit', amount: 10, reference: sub.id }, { method: 'cash', amount: 20 }]);
    expect(await h.adapter.getMembershipCreditCents(sub.id)).toBe(1500);

    await expect(sale([{ method: 'membership_credit', amount: 30, reference: sub.id }])).rejects.toThrow(/does not cover/);
    expect(await h.adapter.getMembershipCreditCents(sub.id)).toBe(1500);
  });

  it('refuses credit once the subscription is no longer active', async () => {
    const sub = await arrange({ prepaidCreditCents: 2500 });
    await h.adapter.renewSubscription(renewal(sub.id, '2026-03-01', '2026-04-01'));
    await h.adapter.changeSubscriptionStatus(sub.id, { from: ['active'], to: 'paused' });
    await expect(sale([{ method: 'membership_credit', amount: 5, reference: sub.id }, { method: 'cash', amount: 25 }])).rejects.toThrow(/not active/);
  });

  it('records free item use with the sale and stops at the limit', async () => {
    const sub = await arrange({});
    const use = (qty: number, periodStart = '2026-03-01') => ({ subscriptionId: sub.id, periodStart, productId: 'p-tea', qty, limit: 2 });

    await sale([{ method: 'cash', amount: 30 }], [use(1)]);
    await sale([{ method: 'cash', amount: 30 }], [use(1)]);
    expect(await h.adapter.listBenefitUsage(sub.id, '2026-03-01')).toEqual([{ productId: 'p-tea', qty: 2 }]);

    // The third free item in the period is refused and the whole sale rolls back, payment included.
    await expect(sale([{ method: 'cash', amount: 30 }], [use(1)])).rejects.toThrow(/already used/);
    expect(await h.adapter.listBenefitUsage(sub.id, '2026-03-01')).toEqual([{ productId: 'p-tea', qty: 2 }]);

    // The next period starts from zero.
    await sale([{ method: 'cash', amount: 30 }], [use(2, '2026-04-01')]);
    expect(await h.adapter.listBenefitUsage(sub.id, '2026-04-01')).toEqual([{ productId: 'p-tea', qty: 2 }]);
  });

  it('refuses a single sale that asks for more than the limit', async () => {
    const sub = await arrange({});
    await expect(
      sale([{ method: 'cash', amount: 30 }], [{ subscriptionId: sub.id, periodStart: '2026-03-01', productId: 'p-tea', qty: 3, limit: 2 }])
    ).rejects.toThrow(/already used/);
  });
});
