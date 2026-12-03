import { expect, it } from 'vitest';
import { describeSqlite, useFreshSqlite } from '../../adapters/db/__tests__/sqliteHarness';
import { creditRefundCents, planBenefitRestore, sumClaimed } from '../../adapters/db/memberships';

/** Returns give back free item use and credit (T-66), against a real migrated SQLite database. */
describeSqlite('returns give back membership benefits', () => {
  const h = useFreshSqlite();
  const PRODUCT = 'p-tea';
  let seq = 0;

  async function arrange() {
    const customer = await h.adapter.createCustomer({ name: 'Ada', email: 'ada@example.com' });
    const plan = await h.adapter.createMembershipPlan({ name: 'Gold', priceCents: 5000, interval: 'month', benefits: {}, active: true });
    return h.adapter.createSubscription({ customerId: String(customer.id), planId: plan.id, startDate: '2026-03-01' });
  }

  const use = (subId: string, qty: number) => ({ subscriptionId: subId, periodStart: '2026-03-01', productId: PRODUCT, qty, limit: 5 });

  const sale = (payments: unknown[], membershipUse: unknown[] = []) =>
    h.adapter.createOrder({
      items: [], subtotal: 30, discountTotal: 0, taxTotal: 0, total: 30, paymentMethod: 'Split',
      customerEmail: 'ada@example.com', payments, membershipUse,
    });

  async function giveCredit(subId: string, cents: number) {
    h.db.prepare("INSERT INTO membership_credit_ledger (subscription_id, kind, amount_cents, period_start) VALUES (?, 'grant', ?, '2026-03-01')").run(subId, cents);
  }

  /** A return row with one line of `qty` units of the free product. */
  async function ret(orderId: unknown, qty: number) {
    const r = await h.adapter.createReturn({
      originalOrderId: orderId, returnNumber: `R-${++seq}`, subtotal: 10, total: 10,
      items: [{ originalOrderItemId: null, productId: PRODUCT, nameSnapshot: 'Tea', originalQuantity: 5, returnQuantity: qty, unitPrice: 5, lineTotal: 5 * qty }],
    });
    return String(r.id);
  }

  it('restores a returned free item in the current period, once', async () => {
    const sub = await arrange();
    const order = await sale([{ method: 'cash', amount: 30 }], [use(sub.id, 2)]);
    expect(await h.adapter.listBenefitUsage(sub.id, '2026-03-01')).toEqual([{ productId: PRODUCT, qty: 2 }]);

    const r = await ret(order.id, 1);
    expect(await h.adapter.restoreMembershipBenefitsForReturn(r, 0)).toEqual({ restoredUnits: 1, creditCents: 0 });
    expect(await h.adapter.listBenefitUsage(sub.id, '2026-03-01')).toEqual([{ productId: PRODUCT, qty: 1 }]);

    // A repeat of the same return changes nothing.
    expect(await h.adapter.restoreMembershipBenefitsForReturn(r, 0)).toEqual({ restoredUnits: 0, creditCents: 0 });
    expect(await h.adapter.listBenefitUsage(sub.id, '2026-03-01')).toEqual([{ productId: PRODUCT, qty: 1 }]);
  });

  it('restores partial returns up to the free units and no further', async () => {
    const sub = await arrange();
    const order = await sale([{ method: 'cash', amount: 30 }], [use(sub.id, 2)]);
    await h.adapter.restoreMembershipBenefitsForReturn(await ret(order.id, 1), 0);
    // Returning 3 more only has one free unit left to give back.
    expect((await h.adapter.restoreMembershipBenefitsForReturn(await ret(order.id, 3), 0)).restoredUnits).toBe(1);
    expect(await h.adapter.listBenefitUsage(sub.id, '2026-03-01')).toEqual([{ productId: PRODUCT, qty: 0 }]);
  });

  it('does not reopen a period that has ended', async () => {
    const sub = await arrange();
    const order = await sale([{ method: 'cash', amount: 30 }], [use(sub.id, 2)]);
    h.db.prepare("UPDATE subscriptions SET current_period_start = '2026-04-01' WHERE id = ?").run(sub.id);

    expect((await h.adapter.restoreMembershipBenefitsForReturn(await ret(order.id, 2), 0)).restoredUnits).toBe(0);
    expect(await h.adapter.listBenefitUsage(sub.id, '2026-03-01')).toEqual([{ productId: PRODUCT, qty: 2 }]);
  });

  it('puts credit back once, linked to the return, never beyond what was paid', async () => {
    const sub = await arrange();
    await giveCredit(sub.id, 2500);
    const order = await sale([{ method: 'membership_credit', amount: 10, reference: sub.id }, { method: 'cash', amount: 20 }]);
    expect(await h.adapter.getMembershipCreditCents(sub.id)).toBe(1500);
    expect(await h.adapter.getMembershipCreditRefundRoom(String(order.id))).toEqual({ subscriptionId: sub.id, paidCents: 1000, refundedCents: 0 });

    const r = await ret(order.id, 1);
    expect((await h.adapter.restoreMembershipBenefitsForReturn(r, 400)).creditCents).toBe(400);
    expect((await h.adapter.restoreMembershipBenefitsForReturn(r, 400)).creditCents).toBe(0);
    // A retry of the same return sees the room as it was, so the card share and its idempotency key do not change.
    expect(await h.adapter.getMembershipCreditRefundRoom(String(order.id), r)).toMatchObject({ refundedCents: 0 });
    expect(await h.adapter.getMembershipCreditRefundRoom(String(order.id))).toMatchObject({ refundedCents: 400 });
    expect(await h.adapter.getMembershipCreditCents(sub.id)).toBe(1900);
    expect(h.db.prepare("SELECT return_id, order_id FROM membership_credit_ledger WHERE kind = 'refund'").all()).toEqual([{ return_id: r, order_id: order.id }]);

    // A second return can only take back the 600 still unrefunded.
    expect((await h.adapter.restoreMembershipBenefitsForReturn(await ret(order.id, 1), 900)).creditCents).toBe(600);
    expect(await h.adapter.getMembershipCreditCents(sub.id)).toBe(2500);
  });

  it('rejects a refund row without a return link being duplicated for one return', async () => {
    const sub = await arrange();
    const order = await sale([{ method: 'cash', amount: 30 }]);
    const r = await ret(order.id, 1);
    const insert = () =>
      h.db.prepare("INSERT INTO membership_credit_ledger (subscription_id, kind, amount_cents, return_id) VALUES (?, 'refund', 100, ?)").run(sub.id, r);
    insert();
    expect(insert).toThrow(/UNIQUE/);
  });
});

describe('restore planning', () => {
  const uses = [{ subscriptionId: 's', periodStart: '2026-03-01', productId: 'a', qty: 2, limit: 3 }];

  it('limits a return to the free units not yet claimed', () => {
    expect(planBenefitRestore(uses, new Map([['a', 5]]), new Map())).toEqual([{ subscriptionId: 's', periodStart: '2026-03-01', productId: 'a', qty: 2 }]);
    expect(planBenefitRestore(uses, new Map([['a', 5]]), new Map([['a', 1]]))[0].qty).toBe(1);
    expect(planBenefitRestore(uses, new Map([['b', 1]]), new Map())).toEqual([]);
    expect(sumClaimed([[{ subscriptionId: 's', periodStart: 'p', productId: 'a', qty: 1 }], [{ subscriptionId: 's', periodStart: 'p', productId: 'a', qty: 2 }]]).get('a')).toBe(3);
  });

  it('refunds credit in proportion and within the unrefunded credit', () => {
    const room = { subscriptionId: 's', paidCents: 1000, refundedCents: 0 };
    expect(creditRefundCents(room, 1500, 3000)).toBe(500);
    expect(creditRefundCents(room, 3000, 3000)).toBe(1000);
    expect(creditRefundCents({ ...room, refundedCents: 800 }, 3000, 3000)).toBe(200);
    expect(creditRefundCents(room, 100, 0)).toBe(0);
  });
});
