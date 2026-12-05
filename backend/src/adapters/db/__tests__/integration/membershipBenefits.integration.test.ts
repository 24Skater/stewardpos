import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'crypto';
import { connect, tag, type Harness } from './harness';

/**
 * Membership benefit usage and the prepaid credit ledger against a real Postgres, as the app role under
 * row-level security: two sales racing for the last free item cannot both take it, credit is granted once
 * per period, and org B sees none of org A's rows.
 */
let h: Harness;
const mark = tag();
const ORG_A = '00000000-0000-4000-8000-0000000037a1';
const ORG_B = '00000000-0000-4000-8000-0000000037b2';
const ORGS = [ORG_A, ORG_B];
const PRODUCT = randomUUID();
const EMAIL = `${mark}-sale@example.com`;

async function member(org: string, label: string, benefits: object = {}) {
  const adapter = h.as(org);
  const customer = await adapter.createCustomer({ name: `${mark} ${label}`, email: `${mark}-${label}@example.com` });
  const plan = await adapter.createMembershipPlan({ name: `${mark} ${label}`, priceCents: 5000, interval: 'month', benefits, active: true });
  return adapter.createSubscription({ customerId: String(customer.id), planId: plan.id, startDate: '2026-03-01' });
}

const renewal = (subscriptionId: string, periodStart: string, nextRenewalAt: string) => ({
  subscriptionId, periodStart, nextRenewalAt,
  invoice: {
    source: { kind: 'lines' as const, customerId: null, lines: [], subtotalCents: 5000, taxCents: 0, totalCents: 5000 },
    status: 'sent' as const, issueDate: periodStart, dueDate: periodStart, notes: null, actorId: null, nowMs: Date.now(),
  },
});

const sale = (org: string, payments: unknown[], membershipUse: unknown[] = []) =>
  h.as(org).createOrder({
    items: [], subtotal: 10, discountTotal: 0, taxTotal: 0, total: 10, paymentMethod: 'Split', customerEmail: EMAIL, payments, membershipUse,
  });

beforeAll(async () => {
  h = await connect();
  for (const [i, orgId] of ORGS.entries()) {
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $2) ON CONFLICT (id) DO NOTHING', [orgId, `${mark}-${i}`]);
  }
}, 30_000);

afterAll(async () => {
  const mine = 'SELECT id FROM subscriptions WHERE org_id = ANY($1)';
  await h.query('DELETE FROM membership_credit_ledger WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM return_items WHERE return_id IN (SELECT id FROM returns WHERE customer_email = $1)', [EMAIL]);
  await h.query('DELETE FROM returns WHERE customer_email = $1', [EMAIL]);
  await h.query('DELETE FROM membership_benefit_usage WHERE org_id = ANY($1)', [ORGS]);
  await h.query("DELETE FROM outbox_events WHERE event_type IN ('subscription.renewed', 'order.created') AND org_id = ANY($1)", [ORGS]);
  await h.query('DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE customer_email = $1)', [EMAIL]);
  await h.query('DELETE FROM orders WHERE customer_email = $1', [EMAIL]);
  await h.query(`DELETE FROM subscription_renewals WHERE subscription_id IN (${mine})`, [ORGS]);
  await h.query('DELETE FROM invoice_lines WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM invoices WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM invoice_counters WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM subscriptions WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM membership_plans WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM customers WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [ORGS]);
  await h.close();
});

describe('free item limit', () => {
  it('lets only the sales within the limit through when they race', async () => {
    const sub = await member(ORG_A, 'race');
    const use = { subscriptionId: sub.id, periodStart: '2026-03-01', productId: PRODUCT, qty: 1, limit: 2 };

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => sale(ORG_A, [{ method: 'cash', amount: 10 }], [use]))
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejected).toHaveLength(3);
    expect(rejected.every((r) => (r.reason as { code?: string }).code === 'MEMBERSHIP_BENEFIT_LIMIT')).toBe(true);
    expect(await h.as(ORG_A).listBenefitUsage(sub.id, '2026-03-01')).toEqual([{ productId: PRODUCT, qty: 2 }]);
    const orders = await h.query('SELECT 1 FROM orders WHERE customer_email = $1 AND id IN (SELECT order_id FROM payments)', [EMAIL]);
    expect(orders.rows.length).toBeGreaterThanOrEqual(2);
  });

  it('starts the next period from zero', async () => {
    const sub = await member(ORG_A, 'reset');
    const use = (periodStart: string) => ({ subscriptionId: sub.id, periodStart, productId: PRODUCT, qty: 1, limit: 1 });
    await sale(ORG_A, [{ method: 'cash', amount: 10 }], [use('2026-03-01')]);
    await expect(sale(ORG_A, [{ method: 'cash', amount: 10 }], [use('2026-03-01')])).rejects.toThrow(/already used/);
    await sale(ORG_A, [{ method: 'cash', amount: 10 }], [use('2026-04-01')]);
  });
});

describe('prepaid credit', () => {
  it('grants once per period even when renewals race, and cannot be overspent', async () => {
    const sub = await member(ORG_A, 'credit', { prepaidCreditCents: 1500 });
    const results = await Promise.all([
      h.as(ORG_A).renewSubscription(renewal(sub.id, '2026-03-01', '2026-04-01')),
      h.as(ORG_A).renewSubscription(renewal(sub.id, '2026-03-01', '2026-04-01')),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await h.as(ORG_A).getMembershipCreditCents(sub.id)).toBe(1500);

    // Two sales of 10.00 against 15.00 of credit: exactly one fits.
    const spend = () => sale(ORG_A, [{ method: 'membership_credit', amount: 10, reference: sub.id }]);
    const raced = await Promise.allSettled([spend(), spend()]);
    expect(raced.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await h.as(ORG_A).getMembershipCreditCents(sub.id)).toBe(500);
  });
});

describe('across two orgs', () => {
  it('hides org B usage and credit from org A and refuses A spending B credit', async () => {
    const b = await member(ORG_B, 'other', { prepaidCreditCents: 1000 });
    await h.as(ORG_B).renewSubscription(renewal(b.id, '2026-03-01', '2026-04-01'));
    await sale(ORG_B, [{ method: 'cash', amount: 10 }], [{ subscriptionId: b.id, periodStart: '2026-03-01', productId: PRODUCT, qty: 1, limit: 1 }]);

    const asA = h.as(ORG_A);
    expect(await asA.listBenefitUsage(b.id, '2026-03-01')).toEqual([]);
    expect(await asA.getMembershipCreditCents(b.id)).toBe(0);
    await expect(sale(ORG_A, [{ method: 'membership_credit', amount: 10, reference: b.id }])).rejects.toThrow(/not active/);

    expect(await h.as(ORG_B).listBenefitUsage(b.id, '2026-03-01')).toEqual([{ productId: PRODUCT, qty: 1 }]);
    expect(await h.as(ORG_B).getMembershipCreditCents(b.id)).toBe(1000);
    const usage = await h.query('SELECT qty FROM membership_benefit_usage WHERE subscription_id = $1', [b.id]);
    expect(usage.rows).toHaveLength(1);
  });
});

describe('returns give back benefits', () => {
  it('restores usage and credit once, and org A cannot see org B refund rows', async () => {
    const b = await member(ORG_B, 'ret', { prepaidCreditCents: 1000 });
    const asB = h.as(ORG_B);
    await asB.renewSubscription(renewal(b.id, '2026-03-01', '2026-04-01'));
    const order = await sale(ORG_B, [{ method: 'membership_credit', amount: 10, reference: b.id }], [{ subscriptionId: b.id, periodStart: '2026-03-01', productId: PRODUCT, qty: 1, limit: 1 }]);
    const ret = await asB.createReturn({
      originalOrderId: order.id, returnNumber: `${mark}-R1`, customerEmail: EMAIL, subtotal: 10, total: 10,
      items: [{ originalOrderItemId: null, productId: PRODUCT, nameSnapshot: 'Tea', originalQuantity: 1, returnQuantity: 1, unitPrice: 10, lineTotal: 10 }],
    });

    expect(await asB.restoreMembershipBenefitsForReturn(String(ret.id), 1000)).toEqual({ restoredUnits: 1, creditCents: 1000 });
    expect(await asB.restoreMembershipBenefitsForReturn(String(ret.id), 1000)).toEqual({ restoredUnits: 0, creditCents: 0 });
    expect(await asB.getMembershipCreditCents(b.id)).toBe(1000);
    expect(await asB.listBenefitUsage(b.id, '2026-03-01')).toEqual([{ productId: PRODUCT, qty: 0 }]);

    const asA = h.as(ORG_A);
    expect(await asA.getMembershipCreditRefundRoom(String(order.id))).toBeNull();
    expect(await asA.getMembershipCreditCents(b.id)).toBe(0);
    expect(await asA.restoreMembershipBenefitsForReturn(String(ret.id), 1000)).toEqual({ restoredUnits: 0, creditCents: 0 });
    const rows = await h.query("SELECT 1 FROM membership_credit_ledger WHERE kind = 'refund' AND return_id = $1", [ret.id]);
    expect(rows.rows).toHaveLength(1);
  });
});
