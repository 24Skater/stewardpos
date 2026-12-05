import { beforeEach, expect, it, vi } from 'vitest';
import { describeSqlite, useFreshSqlite, seedUser } from '../../adapters/db/__tests__/sqliteHarness';
import type { SQLiteAdapter } from '../../adapters/db/SQLiteAdapter';
import type { AuthRequest } from '../../api/middleware/auth';
import type { RecurringPort } from '../../recurring/RecurringPort';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/errors';

/** Card renewals against a real migrated SQLite database; the processor is a fake port, no network. */
const state: { adapter?: SQLiteAdapter; port?: RecurringPort } = {};
vi.mock('../database', () => ({ default: { getAdapter: () => state.adapter } }));
vi.mock('../../recurring', () => ({ resolveRecurring: async () => state.port }));
vi.mock('../email', () => ({ sendEmail: async () => ({ status: 'sent' }) }));
vi.mock('../sms', () => ({ sendSms: async () => ({ status: 'sent' }) }));

const memberships = await import('../memberships');
const cards = await import('../membershipCards');

const at = (date: string, hour = 12) => new Date(`${date}T${String(hour).padStart(2, '0')}:00:00Z`);
const req = { headers: {}, user: { id: 'u1' } } as unknown as AuthRequest;

describeSqlite('card renewals', () => {
  const h = useFreshSqlite();
  const charge = vi.fn();
  const createCustomer = vi.fn(async () => 'cus_1');
  const createSetupIntent = vi.fn(async () => ({ clientSecret: 'seti_secret' }));
  const attachPaymentMethod = vi.fn(async () => ({ customerRef: 'cus_1', paymentMethodRef: 'pm_1' }));

  async function arrange(card = true) {
    state.adapter = h.adapter;
    state.port = { enabled: true, createCustomer, createSetupIntent, attachPaymentMethod, charge };
    req.user = { id: await seedUser(h.adapter, 'staff@example.com') } as AuthRequest['user'];
    const customer = await h.adapter.createCustomer({ name: 'Ada', email: 'ada@example.com' });
    const plan = await h.adapter.createMembershipPlan({ name: 'Family', priceCents: 5000, interval: 'month', benefits: {}, active: true });
    const sub = await h.adapter.createSubscription({ customerId: String(customer.id), planId: plan.id, startDate: '2026-03-01' });
    if (card) await h.adapter.setSubscriptionCard(sub.id, { customerRef: 'cus_1', paymentMethodRef: 'pm_1' });
    return sub;
  }
  const latest = async (id: string) => (await h.adapter.getSubscription(id))!;
  const payments = async (id: string) => (await h.adapter.getInvoice((await latest(id)).latestInvoiceId!))!.payments;

  beforeEach(() => {
    charge.mockReset();
    createCustomer.mockClear();
    attachPaymentMethod.mockClear();
  });

  it('charges a due card renewal and records the payment as card with the intent id', async () => {
    const sub = await arrange();
    charge.mockResolvedValue({ status: 'succeeded', paymentIntentId: 'pi_1' });

    await memberships.runRenewals(at('2026-03-01'));

    expect(charge).toHaveBeenCalledWith('cus_1', 5000, `renewal:${sub.id}:2026-03-01`, expect.objectContaining({ paymentMethodRef: 'pm_1' }));
    expect(await payments(sub.id)).toMatchObject([{ method: 'card', amountCents: 5000, reference: 'pi_1' }]);
    expect((await latest(sub.id)).latestInvoicePaid).toBe(true);
  });

  it('does not charge a manual subscription', async () => {
    await arrange(false);
    await memberships.runRenewals(at('2026-03-01'));
    expect(charge).not.toHaveBeenCalled();
  });

  it('does not charge again after a success, however often the job runs', async () => {
    const sub = await arrange();
    charge.mockResolvedValue({ status: 'succeeded', paymentIntentId: 'pi_1' });

    await memberships.runRenewals(at('2026-03-01'));
    await memberships.runRenewals(at('2026-03-01', 18));
    await memberships.runRenewals(at('2026-03-02'));

    expect(charge).toHaveBeenCalledTimes(1);
    expect(await payments(sub.id)).toHaveLength(1);
  });

  it('retries a declined card with the same idempotency key and ends in past_due', async () => {
    const sub = await arrange();
    charge.mockResolvedValue({ status: 'failed', paymentIntentId: 'pi_x', failureReason: 'card_declined' });

    await memberships.runRenewals(at('2026-03-01'));
    await memberships.runRenewals(at('2026-03-01', 18));
    await memberships.runRenewals(at('2026-03-04'));
    await memberships.runRenewals(at('2026-03-08'));

    const keys = new Set(charge.mock.calls.map((c) => c[2]));
    expect(keys).toEqual(new Set([`renewal:${sub.id}:2026-03-01`]));
    expect(charge.mock.calls.length).toBeGreaterThan(1);
    expect(await payments(sub.id)).toHaveLength(0);
    expect((await latest(sub.id)).status).toBe('past_due');
  });

  it('records the payment on a later pass when the first attempt succeeded at the processor but was not recorded', async () => {
    const sub = await arrange();
    charge.mockRejectedValueOnce(new Error('network down')).mockResolvedValue({ status: 'succeeded', paymentIntentId: 'pi_1' });

    await memberships.runRenewals(at('2026-03-01'));
    expect(await payments(sub.id)).toHaveLength(0);
    await memberships.runRenewals(at('2026-03-01', 18));

    expect(charge.mock.calls[0][2]).toBe(charge.mock.calls[1][2]);
    expect(await payments(sub.id)).toHaveLength(1);
  });

  it('leaves a pending charge unpaid for the webhook and records it once however often it is reported', async () => {
    const sub = await arrange();
    charge.mockResolvedValue({ status: 'pending', paymentIntentId: 'pi_p' });
    await memberships.runRenewals(at('2026-03-01'));
    const invoiceId = (await latest(sub.id)).latestInvoiceId!;

    expect(await cards.recordRenewalPayment(invoiceId, 'pi_p', 5000)).toBe(true);
    expect(await cards.recordRenewalPayment(invoiceId, 'pi_p', 5000)).toBe(false);

    expect(await payments(sub.id)).toHaveLength(1);
  });

  it('does not charge when Stripe is not configured', async () => {
    await arrange();
    state.port = { ...(state.port as RecurringPort), enabled: false };
    await memberships.runRenewals(at('2026-03-01'));
    expect(charge).not.toHaveBeenCalled();
  });

  it('switches to card through setup, keeping references only', async () => {
    const sub = await arrange(false);

    expect(await cards.beginCardSetup(req, sub.id)).toEqual({ clientSecret: 'seti_secret' });
    expect(createCustomer).toHaveBeenCalledTimes(1);
    expect((await latest(sub.id)).paymentMode).toBe('manual');

    const done = await cards.completeCardSetup(req, sub.id, 'seti_1');
    expect(done).toMatchObject({ paymentMode: 'card', cardCustomerRef: 'cus_1', cardPaymentMethodRef: 'pm_1' });

    await cards.beginCardSetup(req, sub.id);
    expect(createCustomer).toHaveBeenCalledTimes(1);

    const removed = await cards.removeCard(req, sub.id);
    expect(removed).toMatchObject({ paymentMode: 'manual', cardPaymentMethodRef: null });
  });

  it('refuses a setup token from another customer and a cancelled subscription', async () => {
    const sub = await arrange();
    attachPaymentMethod.mockResolvedValueOnce({ customerRef: 'cus_other', paymentMethodRef: 'pm_9' });
    await expect(cards.completeCardSetup(req, sub.id, 'seti_x')).rejects.toBeInstanceOf(ValidationError);

    await memberships.cancelSubscription(req, sub.id);
    await expect(cards.beginCardSetup(req, sub.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(cards.removeCard(req, sub.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(cards.beginCardSetup(req, '00000000-0000-0000-0000-00000000dead')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('stores no card number, expiry or cvc anywhere in the schema', () => {
    const tables = h.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
    const columns = tables.flatMap((t) => (h.db.prepare(`PRAGMA table_info("${t.name}")`).all() as Array<{ name: string }>).map((c) => c.name));
    expect(columns.filter((c) => /^(pan|card_number|cardnumber|cvc|cvv|card_cvc|exp_month|exp_year|card_expiry)$/i.test(c))).toEqual([]);
    const sub = h.db.prepare('PRAGMA table_info(subscriptions)').all() as Array<{ name: string }>;
    expect(sub.map((c) => c.name)).toEqual(expect.arrayContaining(['card_token_ref', 'stripe_customer_ref']));
  });
});
