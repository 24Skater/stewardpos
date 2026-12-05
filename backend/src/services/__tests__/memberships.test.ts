import { beforeEach, describe, expect, it, vi } from 'vitest';
import { describeSqlite, useFreshSqlite, seedUser } from '../../adapters/db/__tests__/sqliteHarness';
import type { SQLiteAdapter } from '../../adapters/db/SQLiteAdapter';
import type { AuthRequest } from '../../api/middleware/auth';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/errors';

/**
 * The renewal job and the admin operations, against a real migrated SQLite database. Only the outgoing
 * email and text are replaced; dates are driven by the `now` handed to `runRenewals`.
 */
const state: { adapter?: SQLiteAdapter } = {};
vi.mock('../database', () => ({ default: { getAdapter: () => state.adapter } }));
const sendEmail = vi.fn(async () => ({ status: 'sent' }));
const sendSms = vi.fn(async () => ({ status: 'sent' }));
vi.mock('../email', () => ({ sendEmail: (m: unknown) => sendEmail(m) }));
vi.mock('../sms', () => ({ sendSms: (...a: unknown[]) => (sendSms as (...x: unknown[]) => unknown)(...a) }));

const memberships = await import('../memberships');

const at = (date: string, hour = 12) => new Date(`${date}T${String(hour).padStart(2, '0')}:00:00Z`);
const req = { headers: {}, user: { id: 'u1' } } as unknown as AuthRequest;
// The acting user must exist: payments and audit rows point at it.

describeSqlite('memberships', () => {
  const h = useFreshSqlite();

  async function arrange(opts: { startDate?: string; email?: string | null; phone?: string; interval?: 'month' | 'quarter' | 'year' } = {}) {
    state.adapter = h.adapter;
    req.user = { id: await seedUser(h.adapter, 'staff@example.com') } as AuthRequest['user'];
    const customer = await h.adapter.createCustomer({ name: 'Ada', email: opts.email === undefined ? 'ada@example.com' : opts.email, phone: opts.phone });
    const plan = await h.adapter.createMembershipPlan({ name: 'Family', priceCents: 5000, interval: opts.interval ?? 'month', benefits: { discountBps: 500 }, active: true });
    const sub = await h.adapter.createSubscription({ customerId: String(customer.id), planId: plan.id, startDate: opts.startDate ?? '2026-03-01' });
    return { customerId: String(customer.id), plan, sub };
  }

  const invoiceCount = async () => (await h.adapter.listInvoices({}, 100, 0)).total;
  const events = (type: string) => h.db.prepare('SELECT payload FROM outbox_events WHERE event_type = ?').all(type);
  const status = async (id: string) => (await h.adapter.getSubscription(id))?.status;

  beforeEach(() => {
    sendEmail.mockClear();
    sendSms.mockClear();
  });

  it('bills a due period once however often the job runs', async () => {
    const { sub } = await arrange();

    const first = await memberships.runRenewals(at('2026-03-01'));
    const second = await memberships.runRenewals(at('2026-03-01', 18));

    expect(first.renewed).toBe(1);
    expect(second.renewed).toBe(0);
    expect(await invoiceCount()).toBe(1);
    const after = (await h.adapter.getSubscription(sub.id))!;
    expect(after).toMatchObject({ currentPeriodStart: '2026-03-01', nextRenewalAt: '2026-04-01', status: 'active' });
    const invoice = (await h.adapter.getInvoice(after.latestInvoiceId!))!;
    expect(invoice).toMatchObject({ totalCents: 5000, status: 'sent', issueDate: '2026-03-01', dueDate: '2026-03-08' });
    expect(events('subscription.renewed')).toHaveLength(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('refuses a second renewal row for the same period', async () => {
    const { sub } = await arrange();
    const renewal = {
      subscriptionId: sub.id, periodStart: '2026-03-01', nextRenewalAt: '2026-04-01',
      invoice: { source: { kind: 'lines' as const, customerId: null, lines: [], subtotalCents: 100, taxCents: 0, totalCents: 100 }, status: 'sent' as const, issueDate: '2026-03-01', dueDate: '2026-03-08', notes: null, actorId: null, nowMs: 1 },
    };
    expect(await h.adapter.renewSubscription(renewal)).not.toBeNull();
    // A stale caller still holding the old period finds nothing due; the unique key is the second guard.
    expect(await h.adapter.renewSubscription(renewal)).toBeNull();
    h.db.prepare('UPDATE subscriptions SET next_renewal_at = ? WHERE id = ?').run('2026-03-01', sub.id);
    expect(await h.adapter.renewSubscription(renewal)).toBeNull();
    expect(await invoiceCount()).toBe(1);
  });

  it('skips a paused subscription and does not back-bill the weeks it was paused', async () => {
    const { sub } = await arrange();
    await memberships.pauseSubscription(req, sub.id);

    expect((await memberships.runRenewals(at('2026-03-05'))).renewed).toBe(0);
    expect(await invoiceCount()).toBe(0);

    await memberships.resumeSubscription(req, sub.id);
    const resumed = (await h.adapter.getSubscription(sub.id))!;
    expect(resumed.status).toBe('active');
    expect(resumed.nextRenewalAt >= '2026-03-01').toBe(true);
  });

  it('refuses invalid status moves', async () => {
    const { sub } = await arrange();
    await expect(memberships.resumeSubscription(req, sub.id)).rejects.toBeInstanceOf(ConflictError);
    await memberships.cancelSubscription(req, sub.id);
    await expect(memberships.cancelSubscription(req, sub.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(memberships.pauseSubscription(req, sub.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(memberships.pauseSubscription(req, '00000000-0000-4000-8000-000000000999')).rejects.toBeInstanceOf(NotFoundError);
    await expect(memberships.resumeSubscription(req, '00000000-0000-4000-8000-000000000999')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('stops renewing once cancelled and says so', async () => {
    const { sub } = await arrange();
    await memberships.cancelSubscription(req, sub.id);

    expect((await memberships.runRenewals(at('2026-03-01'))).renewed).toBe(0);
    expect(await invoiceCount()).toBe(0);
    expect(await status(sub.id)).toBe('cancelled');
    expect(events('subscription.cancelled')).toHaveLength(1);
  });

  it('reminds at -3, 0, +3 and +7 days, then goes past due, once each', async () => {
    const { sub } = await arrange({ startDate: '2026-03-01' });
    await memberships.runRenewals(at('2026-03-01')); // day 0: invoice and reminder
    expect(sendEmail).toHaveBeenCalledTimes(1);

    await memberships.runRenewals(at('2026-03-02'));
    expect(sendEmail).toHaveBeenCalledTimes(1);

    const day3 = await memberships.runRenewals(at('2026-03-04'));
    await memberships.runRenewals(at('2026-03-04', 20));
    expect(day3.reminded).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(await status(sub.id)).toBe('active');

    const day7 = await memberships.runRenewals(at('2026-03-08'));
    await memberships.runRenewals(at('2026-03-09'));
    expect(day7.pastDue).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(3);
    expect(await status(sub.id)).toBe('past_due');
    expect(events('subscription.past_due')).toHaveLength(1);
    // A past-due member is not billed again while the first invoice is open.
    await memberships.runRenewals(at('2026-04-02'));
    expect(await invoiceCount()).toBe(1);
  });

  it('sends the -3 day reminder before the next renewal, to an up-to-date member only', async () => {
    const { sub } = await arrange({ startDate: '2026-03-01' });
    await memberships.runRenewals(at('2026-03-01'));
    await memberships.payLatestInvoice(req, sub.id, { method: 'cash' });
    sendEmail.mockClear();

    await memberships.runRenewals(at('2026-03-27'));
    expect(sendEmail).not.toHaveBeenCalled();
    await memberships.runRenewals(at('2026-03-29'));
    await memberships.runRenewals(at('2026-03-30'));
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'ada@example.com', template: 'membership_reminder' }));
  });

  it('returns a past-due member to active when the renewal invoice is paid', async () => {
    const { sub } = await arrange({ startDate: '2026-03-01' });
    await memberships.runRenewals(at('2026-03-01'));
    await memberships.runRenewals(at('2026-03-08'));
    expect(await status(sub.id)).toBe('past_due');

    const paid = await memberships.payLatestInvoice(req, sub.id, { method: 'zelle', reference: 'Z1' });

    expect(paid.status).toBe('active');
    expect(paid.latestInvoicePaid).toBe(true);
  });

  it('also catches an invoice paid outside the membership screen on the next pass', async () => {
    const { sub } = await arrange({ startDate: '2026-03-01' });
    await memberships.runRenewals(at('2026-03-01'));
    await memberships.runRenewals(at('2026-03-08'));
    const invoiceId = (await h.adapter.getSubscription(sub.id))!.latestInvoiceId!;
    await h.adapter.recordInvoicePayment({ invoiceId, method: 'cash', amountCents: 5000, reference: null, registerId: null, drawerSessionId: null, actorId: null, nowMs: 1 });

    await memberships.runRenewals(at('2026-03-09'));

    expect(await status(sub.id)).toBe('active');
  });

  it('sends a text when the member has a phone and no email, only if texting is on', async () => {
    const { sub } = await arrange({ email: null, phone: '5551234567', startDate: '2026-03-01' });
    await memberships.runRenewals(at('2026-03-01'));
    expect(sendSms).not.toHaveBeenCalled();

    await h.adapter.updateSettings({ features: { sms: true } });
    await memberships.runRenewals(at('2026-03-04'));
    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await status(sub.id)).toBe('active');
  });

  it('uses the store calendar day at the date boundary', async () => {
    await arrange({ startDate: '2026-03-02' });
    await h.adapter.updateSettings({ timezone: 'Pacific/Auckland' });

    // 12:00 UTC on the 1st is already 01:00 on the 2nd in Auckland.
    expect((await memberships.runRenewals(at('2026-03-01'))).renewed).toBe(1);
  });

  it('does not bill early for a store west of UTC', async () => {
    await arrange({ startDate: '2026-03-02' });
    await h.adapter.updateSettings({ timezone: 'America/Los_Angeles' });

    // 02:00 UTC on the 2nd is still the evening of the 1st in Los Angeles.
    expect((await memberships.runRenewals(at('2026-03-02', 2))).renewed).toBe(0);
    expect((await memberships.runRenewals(at('2026-03-02', 20))).renewed).toBe(1);
  });

  it('keeps going when one member cannot be processed', async () => {
    await arrange();
    const spy = vi.spyOn(h.adapter, 'renewSubscription').mockRejectedValueOnce(new Error('boom'));
    expect((await memberships.runRenewals(at('2026-03-01'))).renewed).toBe(0);
    spy.mockRestore();
    expect((await memberships.runRenewals(at('2026-03-01', 13))).renewed).toBe(1);
  });

  it('enrols a customer today and bills the first period straight away', async () => {
    state.adapter = h.adapter;
    const customer = await h.adapter.createCustomer({ name: 'Bo', email: 'bo@example.com' });
    const plan = await h.adapter.createMembershipPlan({ name: 'Solo', priceCents: 1200, interval: 'year', benefits: {}, active: true });

    const sub = await memberships.createSubscription(req, { customerId: String(customer.id), planId: plan.id });

    expect(sub.latestInvoiceId).not.toBeNull();
    expect(sub.nextRenewalAt.slice(5)).toBe(sub.currentPeriodStart.slice(5));
    expect(Number(sub.nextRenewalAt.slice(0, 4))).toBe(Number(sub.currentPeriodStart.slice(0, 4)) + 1);
    expect(await invoiceCount()).toBe(1);
  });

  it('does not bill a future start until it arrives, and refuses bad enrolments', async () => {
    state.adapter = h.adapter;
    const customer = await h.adapter.createCustomer({ name: 'Cy' });
    const plan = await h.adapter.createMembershipPlan({ name: 'Solo', priceCents: 1200, interval: 'month', benefits: {}, active: true });
    const closed = await h.adapter.createMembershipPlan({ name: 'Old', priceCents: 900, interval: 'month', benefits: {}, active: false });
    const cid = String(customer.id);

    const future = await memberships.createSubscription(req, { customerId: cid, planId: plan.id, startDate: '2999-01-01' });
    expect(future.latestInvoiceId).toBeNull();
    await expect(memberships.createSubscription(req, { customerId: cid, planId: plan.id, startDate: '2000-01-01' })).rejects.toBeInstanceOf(ValidationError);
    await expect(memberships.createSubscription(req, { customerId: cid, planId: closed.id })).rejects.toBeInstanceOf(ConflictError);
    await expect(memberships.createSubscription(req, { customerId: cid, planId: '00000000-0000-4000-8000-000000000999' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(memberships.createSubscription(req, { customerId: '00000000-0000-4000-8000-000000000999', planId: plan.id })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('refuses to take payment before there is an invoice, or for a missing subscription', async () => {
    const { sub } = await arrange();
    await expect(memberships.payLatestInvoice(req, sub.id, { method: 'cash' })).rejects.toBeInstanceOf(ConflictError);
    await expect(memberships.payLatestInvoice(req, '00000000-0000-4000-8000-000000000999', { method: 'cash' })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('keeps plans and subscriptions listed and updatable', async () => {
    const { plan, sub, customerId } = await arrange();
    const updated = await h.adapter.updateMembershipPlan(plan.id, { priceCents: 6000, active: false, benefits: { prepaidCreditCents: 1000 } });
    expect(updated).toMatchObject({ priceCents: 6000, active: false, benefits: { prepaidCreditCents: 1000 } });
    expect(await h.adapter.updateMembershipPlan('nope', { name: 'x' })).toBeNull();
    expect(await h.adapter.getMembershipPlan('nope')).toBeNull();
    expect(await h.adapter.listMembershipPlans()).toHaveLength(1);
    expect(await h.adapter.listSubscriptions({ customerId, status: 'active' })).toHaveLength(1);
    expect(await h.adapter.listSubscriptions({ status: 'paused' })).toHaveLength(0);
    expect(memberships.subscriptionToWire((await h.adapter.getSubscription(sub.id))!)).toMatchObject({ price: 60, planName: 'Family' });
    expect(memberships.planToWire(updated!)).toMatchObject({ price: 60 });
  });
});

describe('interval arithmetic', () => {
  it('clamps to the end of a short month and steps quarters and years', () => {
    expect(memberships.addInterval('2026-01-31', 'month')).toBe('2026-02-28');
    expect(memberships.addInterval('2028-01-31', 'month')).toBe('2028-02-29');
    expect(memberships.addInterval('2026-11-15', 'quarter')).toBe('2027-02-15');
    expect(memberships.addInterval('2028-02-29', 'year')).toBe('2029-02-28');
    expect(memberships.daysBetween('2026-02-27', '2026-03-02')).toBe(3);
    expect(memberships.daysBetween('2026-03-02', '2026-02-27')).toBe(-3);
  });
});
