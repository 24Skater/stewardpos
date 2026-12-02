import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, tag, type Harness } from './harness';

/**
 * Membership plans, subscriptions and renewals against a real Postgres, as the app role under
 * row-level security. A period is billed once even when two renewals race, and org B can see, change
 * and bill none of org A's rows.
 */
let h: Harness;
const mark = tag();
const ORG_A = '00000000-0000-4000-8000-0000000036a1';
const ORG_B = '00000000-0000-4000-8000-0000000036b2';
const ORGS = [ORG_A, ORG_B];

function renewal(subscriptionId: string, customerId: string, periodStart = '2026-03-01') {
  return {
    subscriptionId,
    periodStart,
    nextRenewalAt: '2026-04-01',
    invoice: {
      source: {
        kind: 'lines' as const, customerId,
        lines: [{ description: `${mark} dues`, quantity: 1, unitPriceCents: 5000, lineTotalCents: 5000 }],
        subtotalCents: 5000, taxCents: 0, totalCents: 5000,
      },
      status: 'sent' as const, issueDate: periodStart, dueDate: '2026-03-08', notes: null, actorId: null, nowMs: Date.now(),
    },
  };
}

async function member(org: string, label: string) {
  const adapter = h.as(org);
  const customer = await adapter.createCustomer({ name: `${mark} ${label}`, email: `${mark}-${label}@example.com` });
  const plan = await adapter.createMembershipPlan({ name: `${mark} ${label}`, priceCents: 5000, interval: 'month', benefits: { discountBps: 500 }, active: true });
  const sub = await adapter.createSubscription({ customerId: String(customer.id), planId: plan.id, startDate: '2026-03-01' });
  return { customerId: String(customer.id), plan, sub };
}

beforeAll(async () => {
  h = await connect();
  for (const [i, orgId] of ORGS.entries()) {
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $2) ON CONFLICT (id) DO NOTHING', [orgId, `${mark}-${i}`]);
  }
}, 30_000);

afterAll(async () => {
  // The owner is a superuser, which RLS never binds, so this reaches every org's rows.
  const mine = 'SELECT id FROM subscriptions WHERE org_id = ANY($1)';
  await h.query("DELETE FROM outbox_events WHERE event_type LIKE 'subscription.%' AND org_id = ANY($1)", [ORGS]);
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

describe('renewals', () => {
  it('bills a period once even when two renewals race', async () => {
    const { sub, customerId } = await member(ORG_A, 'race');

    const results = await Promise.all([
      h.as(ORG_A).renewSubscription(renewal(sub.id, customerId)),
      h.as(ORG_A).renewSubscription(renewal(sub.id, customerId)),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    const invoices = await h.query('SELECT id FROM invoices WHERE customer_id = $1', [customerId]);
    expect(invoices.rows).toHaveLength(1);
    const after = await h.as(ORG_A).getSubscription(sub.id);
    expect(after).toMatchObject({ currentPeriodStart: '2026-03-01', nextRenewalAt: '2026-04-01', latestInvoicePaid: false });
    expect(after!.latestInvoiceId).toBe(String(invoices.rows[0].id));
    const events = await h.query("SELECT 1 FROM outbox_events WHERE event_type = 'subscription.renewed' AND payload->>'id' = $1", [sub.id]);
    expect(events.rows).toHaveLength(1);
  });

  it('changes status only from an allowed state and queues the event', async () => {
    const { sub } = await member(ORG_A, 'status');
    const asA = h.as(ORG_A);

    expect(await asA.changeSubscriptionStatus(sub.id, { from: ['paused'], to: 'active' })).toBeNull();
    expect(await asA.changeSubscriptionStatus(sub.id, { from: ['active'], to: 'cancelled', event: 'subscription.cancelled' })).toMatchObject({ status: 'cancelled' });
    expect(await asA.renewSubscription(renewal(sub.id, sub.customerId))).toBeNull();
    const events = await h.query("SELECT 1 FROM outbox_events WHERE event_type = 'subscription.cancelled' AND payload->>'id' = $1", [sub.id]);
    expect(events.rows).toHaveLength(1);
  });

  it('records each reminder key once', async () => {
    const { sub } = await member(ORG_A, 'remind');
    expect(await h.as(ORG_A).claimSubscriptionReminder(sub.id, '2026-03-01:0')).toBe(true);
    expect(await h.as(ORG_A).claimSubscriptionReminder(sub.id, '2026-03-01:0')).toBe(false);
    expect(await h.as(ORG_A).claimSubscriptionReminder(sub.id, '2026-03-01:3')).toBe(true);
  });
});

describe('memberships across two orgs', () => {
  let b: Awaited<ReturnType<typeof member>>;

  beforeAll(async () => {
    b = await member(ORG_B, 'other');
  });

  it('hides org B plans and subscriptions from org A', async () => {
    const asA = h.as(ORG_A);

    expect((await asA.listMembershipPlans()).map((p) => p.id)).not.toContain(b.plan.id);
    expect(await asA.getMembershipPlan(b.plan.id)).toBeNull();
    expect((await asA.listSubscriptions({})).map((s) => s.id)).not.toContain(b.sub.id);
    expect(await asA.getSubscription(b.sub.id)).toBeNull();
    expect((await h.as(ORG_B).listSubscriptions({})).map((s) => s.id)).toContain(b.sub.id);
  });

  it('refuses org A any change or billing of org B', async () => {
    const asA = h.as(ORG_A);

    expect(await asA.updateMembershipPlan(b.plan.id, { name: 'hijacked' })).toBeNull();
    expect(await asA.changeSubscriptionStatus(b.sub.id, { from: ['active'], to: 'cancelled' })).toBeNull();
    expect(await asA.renewSubscription(renewal(b.sub.id, b.customerId))).toBeNull();
    expect(await asA.claimSubscriptionReminder(b.sub.id, 'x')).toBe(false);
    expect(await asA.setSubscriptionCard(b.sub.id, { customerRef: 'cus_x', paymentMethodRef: 'pm_x' })).toBeNull();

    const { rows } = await h.query('SELECT status, last_reminder FROM subscriptions WHERE id = $1', [b.sub.id]);
    expect(rows[0]).toMatchObject({ status: 'active', last_reminder: null });
    const card = await h.query('SELECT payment_mode, card_token_ref, stripe_customer_ref FROM subscriptions WHERE id = $1', [b.sub.id]);
    expect(card.rows[0]).toMatchObject({ payment_mode: 'manual', card_token_ref: null, stripe_customer_ref: null });
    const plan = await h.query('SELECT name FROM membership_plans WHERE id = $1', [b.plan.id]);
    expect(plan.rows[0].name).toBe(`${mark} other`);
    const invoices = await h.query('SELECT 1 FROM invoices WHERE customer_id = $1', [b.customerId]);
    expect(invoices.rows).toHaveLength(0);
  });
});
