import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, tag, type Harness } from './harness';
import { ConflictError, ValidationError } from '../../../../utils/errors';
import type { InvoiceStartStatus, NewInvoice } from '../../invoices';

/**
 * Invoices against a real Postgres. The point is concurrency: the number counter is an upsert that
 * row-locks until commit, and a payment locks the invoice row (FOR UPDATE) before reading paid_cents.
 * The database is shared, so numbers are asserted relative to each other (a contiguous run), never
 * as absolute values, and rows are found by the ids this file created.
 */
let h: Harness;
const mark = tag();
const invoiceIds: string[] = [];
const quoteIds: string[] = [];
const customerIds: string[] = [];
const orderIds: string[] = [];
const NOW = Date.now();

let registerId: string;
let locationId: string;
let orgId: string;
let serviceId: string;

const base = { status: 'sent' as InvoiceStartStatus, issueDate: '2026-01-01', dueDate: '2026-01-31', notes: null, actorId: null, nowMs: NOW };

const linesInvoice = (totalCents: number, over: Partial<NewInvoice> = {}, customerId: string | null = null): NewInvoice => ({
  ...base,
  ...over,
  source: {
    kind: 'lines',
    customerId,
    lines: [{ description: 'Work', quantity: 1, unitPriceCents: totalCents, lineTotalCents: totalCents }],
    subtotalCents: totalCents,
    taxCents: 0,
    totalCents,
  },
});

async function create(totalCents = 10_000, over: Partial<NewInvoice> = {}, customerId: string | null = null) {
  const { invoice } = await h.adapter.createInvoice(linesInvoice(totalCents, over, customerId));
  invoiceIds.push(invoice.id);
  return invoice;
}

const pay = (invoiceId: string, amountCents: number, over: Record<string, unknown> = {}) =>
  h.adapter.recordInvoicePayment({
    invoiceId, method: 'card', amountCents, reference: null, registerId: null, drawerSessionId: null, actorId: null, nowMs: NOW, ...over,
  });

async function newCustomer(label: string): Promise<string> {
  const id = String((await h.adapter.createCustomer({ name: `${mark} ${label}`, email: `${mark}-${label}@example.com` })).id);
  customerIds.push(id);
  return id;
}

async function newQuote(customerId?: string, over: Record<string, unknown> = {}): Promise<string> {
  const quote = await h.adapter.createQuote({
    customerId,
    subtotal: 90,
    taxTotal: 7.43,
    total: 97.43,
    notes: `${mark} quote`,
    items: [{ serviceId, description: 'Fix', quantity: 1.5, unitPrice: 60, lineTotal: 90 }],
    ...over,
  });
  quoteIds.push(String(quote.id));
  return String(quote.id);
}

const eventCount = async (type: string, id: string) =>
  Number((await h.query("SELECT COUNT(*) AS n FROM outbox_events WHERE event_type = $1 AND payload->>'id' = $2", [type, id])).rows[0].n);

beforeAll(async () => {
  h = await connect();
  orgId = String((await h.query('INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id', [`${mark} org`, `${mark}-org`])).rows[0].id);
  h.actAs(orgId);
  locationId = String(
    (await h.query('INSERT INTO locations (org_id, name, slug) VALUES ($1, $2, $3) RETURNING id', [orgId, `${mark} loc`, `${mark}-loc`])).rows[0].id
  );
  const register = await h.adapter.createRegister({
    org_id: orgId, location_id: locationId, name: `${mark} register`, register_number: 1, display_code: `${mark}-REG-01`,
  });
  if (typeof register === 'string') throw new Error(`expected a register row, got ${register}`);
  registerId = String(register.id);
  serviceId = String((await h.adapter.createService({ name: `${mark} Labour`, category: 'Work', basePrice: 60 })).id);
}, 30_000);

afterAll(async () => {
  await h.query("DELETE FROM outbox_events WHERE payload->>'id' = ANY($1)", [[...invoiceIds, ...quoteIds]]);
  await h.query('DELETE FROM invoices WHERE id = ANY($1::uuid[])', [invoiceIds]);
  await h.query('DELETE FROM cash_drawer_sessions WHERE register_id = $1', [registerId]);
  await h.query('DELETE FROM payments WHERE order_id = ANY($1::uuid[])', [orderIds]);
  await h.query('DELETE FROM orders WHERE id = ANY($1::uuid[])', [orderIds]);
  await h.query('DELETE FROM quotes WHERE id = ANY($1::uuid[])', [quoteIds]);
  await h.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [customerIds]);
  await h.query('DELETE FROM services WHERE id = $1', [serviceId]);
  await h.query('DELETE FROM registers WHERE id = $1', [registerId]);
  await h.query('DELETE FROM locations WHERE id = $1', [locationId]);
  await h.query('DELETE FROM organizations WHERE id = $1', [orgId]);
  await h.close();
});

describe('invoice numbers', () => {
  it('are sequential and gap-free for concurrent creators', async () => {
    const made = await Promise.all(Array.from({ length: 12 }, () => create(1_000)));
    const numbers = made.map((i) => i.number).sort((a, b) => a - b);
    expect(new Set(numbers).size).toBe(12);
    expect(numbers[11] - numbers[0]).toBe(11);
  });

  it('give a rolled-back invoice its number back', async () => {
    const before = await create(1_000);
    await expect(h.adapter.createInvoice(linesInvoice(0))).rejects.toBeInstanceOf(ValidationError);
    const after = await create(1_000);
    expect(after.number).toBe(before.number + 1);
    expect(after.displayNumber).toMatch(/^INV-\d{6,}$/);
  });
});

describe('quote conversion', () => {
  it('copies the quoted lines and totals exactly and accepts the quote', async () => {
    const customerId = await newCustomer('quoted');
    const quoteId = await newQuote(customerId);
    const { invoice, quoteAccepted } = await h.adapter.createInvoice({ ...base, source: { kind: 'quote', quoteId } });
    invoiceIds.push(invoice.id);

    expect(quoteAccepted).toBe(true);
    expect(invoice).toMatchObject({ customerId, quoteId, subtotalCents: 9000, taxCents: 743, totalCents: 9743, issueDate: '2026-01-01', dueDate: '2026-01-31' });
    expect(invoice.lines[0]).toMatchObject({ description: 'Fix', quantity: 1.5, unitPriceCents: 6000, lineTotalCents: 9000 });
    expect((await h.adapter.getQuoteById(quoteId)).status).toBe('accepted');
    expect(await eventCount('invoice.created', invoice.id)).toBe(1);
    expect(await eventCount('quote.accepted', quoteId)).toBe(1);
  });

  it('refuses a second conversion, including four at once', async () => {
    const quoteId = await newQuote();
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => h.adapter.createInvoice({ ...base, source: { kind: 'quote', quoteId } }))
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    expect(ok).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(ConflictError);
    if (ok[0].status === 'fulfilled') invoiceIds.push(ok[0].value.invoice.id);
    expect(Number((await h.query('SELECT COUNT(*) AS n FROM invoices WHERE quote_id = $1', [quoteId])).rows[0].n)).toBe(1);
  });

  it('refuses rejected and expired quotes', async () => {
    const rejected = await newQuote();
    await h.adapter.updateQuoteStatus(rejected, 'rejected');
    const expired = await newQuote(undefined, { expiresAt: NOW - 60_000 });
    for (const quoteId of [rejected, expired]) {
      await expect(h.adapter.createInvoice({ ...base, source: { kind: 'quote', quoteId } })).rejects.toBeInstanceOf(ConflictError);
    }
  });
});

describe('payments', () => {
  it('moves partly_paid then paid and emits invoice.paid once', async () => {
    const inv = await create(10_000, { status: 'draft' });
    expect((await pay(inv.id, 2_500)).invoice).toMatchObject({ status: 'partly_paid', paidCents: 2_500 });
    expect(await eventCount('invoice.paid', inv.id)).toBe(0);
    const done = await pay(inv.id, 7_500);
    expect(done.invoice).toMatchObject({ status: 'paid', balanceCents: 0 });
    expect(await eventCount('invoice.paid', inv.id)).toBe(1);
    await expect(pay(inv.id, 1)).rejects.toMatchObject({ code: 'INVOICE_PAID' });
  });

  it('refuses over-payment and changes nothing', async () => {
    const inv = await create(10_000);
    await pay(inv.id, 4_000);
    await expect(pay(inv.id, 6_001)).rejects.toBeInstanceOf(ValidationError);
    expect((await h.adapter.getInvoice(inv.id))?.paidCents).toBe(4_000);
  });

  it('cannot overpay under concurrency: only as many payments as fit succeed', async () => {
    const inv = await create(10_000);
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => pay(inv.id, 3_000)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(ValidationError);
    const after = await h.adapter.getInvoice(inv.id);
    expect(after?.paidCents).toBe(9_000);
    expect(after?.payments).toHaveLength(3);
    expect(after?.status).toBe('partly_paid');
  });

  it('cannot be voided after a payment, and a void invoice takes no payment', async () => {
    const paid = await create();
    await pay(paid.id, 1);
    await expect(h.adapter.voidInvoice(paid.id)).rejects.toMatchObject({ code: 'INVOICE_HAS_PAYMENTS' });

    const open = await create();
    expect((await h.adapter.voidInvoice(open.id)).status).toBe('void');
    expect(await eventCount('invoice.voided', open.id)).toBe(1);
    await expect(pay(open.id, 1)).rejects.toMatchObject({ code: 'INVOICE_VOID' });
  });

  it('a concurrent payment and void cannot both win', async () => {
    const inv = await create();
    const results = await Promise.allSettled([pay(inv.id, 500), h.adapter.voidInvoice(inv.id)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const after = await h.adapter.getInvoice(inv.id);
    // Whichever took the invoice lock first wins; the loser sees its result and is refused.
    expect(after?.status === 'void' ? { paid: after.paidCents, payments: after.payments.length } : { paid: after?.paidCents, payments: after?.payments.length })
      .toEqual(after?.status === 'void' ? { paid: 0, payments: 0 } : { paid: 500, payments: 1 });
  });
});

describe('overdue job', () => {
  it('flips sent and part-paid invoices past due with a balance, idempotently', async () => {
    const sent = await create(10_000, { dueDate: '2000-01-10' });
    const part = await create(10_000, { dueDate: '2000-01-10' });
    await pay(part.id, 100);
    const draft = await create(10_000, { dueDate: '2000-01-10', status: 'draft' });
    const settled = await create(10_000, { dueDate: '2000-01-10' });
    await pay(settled.id, 10_000);
    const future = await create(10_000, { dueDate: '2999-01-10' });

    await h.adapter.markInvoicesOverdue('2026-06-01');
    const status = async (id: string) => (await h.adapter.getInvoice(id))?.status;
    expect([await status(sent.id), await status(part.id)]).toEqual(['overdue', 'overdue']);
    expect([await status(draft.id), await status(settled.id), await status(future.id)]).toEqual(['draft', 'paid', 'sent']);
    expect(await h.adapter.markInvoicesOverdue('2026-06-01')).toBe(0);
  });
});

describe('drawer cash', () => {
  it('counts a cash invoice payment in the drawer expected cash, and a card one not', async () => {
    const session = await h.adapter.openDrawerSession({ registerId, openingFloat: 100 });
    const sessionId = String(session.id);
    const inv = await create(10_000);
    await pay(inv.id, 2_550, { method: 'cash', registerId, drawerSessionId: sessionId });
    await pay(inv.id, 1_000, { method: 'card', registerId });
    await pay(inv.id, 500, { method: 'cash' });
    expect(await h.adapter.getExpectedDrawerCash(sessionId)).toBe(125.5);
    await h.adapter.closeDrawerSession(sessionId, 125.5, 125.5);
  });
});

describe('outliving what they point at', () => {
  it('survive deleting the customer, quote and order', async () => {
    const customerId = await newCustomer('erased');
    const quoteId = await newQuote(customerId);
    const { invoice } = await h.adapter.createInvoice({ ...base, source: { kind: 'quote', quoteId } });
    invoiceIds.push(invoice.id);
    const order = await h.adapter.createOrder({ subtotal: 10, total: 10, paymentMethod: 'Card' });
    orderIds.push(String(order.id));
    await pay(invoice.id, 1_000);
    await h.query('UPDATE invoice_payments SET order_id = $1 WHERE invoice_id = $2', [String(order.id), invoice.id]);

    await h.query('DELETE FROM payments WHERE order_id = $1', [String(order.id)]);
    await h.query('DELETE FROM orders WHERE id = $1', [String(order.id)]);
    expect(await h.adapter.permanentDeleteCustomer(customerId)).toBe(true);

    const after = await h.adapter.getInvoice(invoice.id);
    expect(after).toMatchObject({ customerId: null, quoteId: null, paidCents: 1_000, totalCents: 9743 });
    expect(after?.payments[0].orderId).toBeNull();
    expect(after?.lines).toHaveLength(1);
  });

  it('survive a plain customer delete', async () => {
    const customerId = await newCustomer('plain');
    const inv = await create(1_000, {}, customerId);
    expect(await h.adapter.deleteCustomer(customerId)).toBe(true);
    expect((await h.adapter.getInvoice(inv.id))?.customerId).toBeNull();
  });
});

describe('list', () => {
  it('filters by status and pages newest first', async () => {
    const customerId = await newCustomer('listed');
    const a = await create(1_000, {}, customerId);
    const b = await create(1_000, { status: 'draft' }, customerId);
    const c = await create(1_000, {}, customerId);
    const page = await h.adapter.listInvoices({ customerId }, 2, 0);
    expect(page.total).toBe(3);
    expect(page.invoices.map((i) => i.id)).toEqual([c.id, b.id]);
    expect((await h.adapter.listInvoices({ customerId }, 2, 2)).invoices.map((i) => i.id)).toEqual([a.id]);
    expect((await h.adapter.listInvoices({ customerId, status: 'draft' }, 10, 0)).invoices.map((i) => i.id)).toEqual([b.id]);
  });
});
