import { expect, it } from 'vitest';
import { describeSqlite, useFreshSqlite, seedUser, MAIN_REGISTER } from './sqliteHarness';
import { ConflictError, NotFoundError, ValidationError } from '../../../utils/errors';
import type { InvoiceStartStatus, NewInvoice } from '../invoices';

const NOW = 1_700_000_000_000;

describeSqlite('invoices on SQLite', () => {
  const h = useFreshSqlite();

  const base = { status: 'sent' as InvoiceStartStatus, issueDate: '2026-01-01', dueDate: '2026-01-31', notes: null, actorId: null, nowMs: NOW };

  const linesInvoice = (totalCents: number, over: Partial<NewInvoice> = {}): NewInvoice => ({
    ...base,
    ...over,
    source: {
      kind: 'lines',
      customerId: null,
      lines: [{ description: 'Work', quantity: 1, unitPriceCents: totalCents, lineTotalCents: totalCents }],
      subtotalCents: totalCents,
      taxCents: 0,
      totalCents,
    },
  });

  const create = async (totalCents = 10_000, over: Partial<NewInvoice> = {}) =>
    (await h.adapter.createInvoice(linesInvoice(totalCents, over))).invoice;

  const pay = (invoiceId: string, amountCents: number, over: Record<string, unknown> = {}) =>
    h.adapter.recordInvoicePayment({
      invoiceId, method: 'card', amountCents, reference: null, registerId: null, drawerSessionId: null, actorId: null, nowMs: NOW, ...over,
    });

  async function quoteFor(over: Record<string, unknown> = {}) {
    const service = await h.adapter.createService({ name: 'Labour', category: 'Work', basePrice: 60 });
    return h.adapter.createQuote({
      subtotal: 90,
      taxTotal: 7.43,
      total: 97.43,
      notes: 'quote note',
      items: [{ serviceId: service.id, description: 'Fix', quantity: 1.5, unitPrice: 60, lineTotal: 90 }],
      ...over,
    });
  }

  const events = (type: string) =>
    h.db.prepare('SELECT payload FROM outbox_events WHERE event_type = ? ORDER BY rowid').all(type) as Array<{ payload: string }>;

  it('numbers invoices sequentially and gives a failed one its number back', async () => {
    const a = await create();
    const b = await create();
    await expect(h.adapter.createInvoice(linesInvoice(0))).rejects.toBeInstanceOf(ValidationError);
    const c = await create();
    expect([a.number, b.number, c.number]).toEqual([1, 2, 3]);
    expect(a.displayNumber).toBe('INV-000001');
    expect(c.status).toBe('sent');
  });

  it('copies a quote exactly: lines, totals and customer, and accepts the quote', async () => {
    const customer = String((await h.adapter.createCustomer({ name: 'Ada', email: 'ada@example.com' })).id);
    const quote = await quoteFor({ customerId: customer });

    const { invoice, quoteAccepted } = await h.adapter.createInvoice({
      ...base, source: { kind: 'quote', quoteId: String(quote.id) },
    });

    expect(quoteAccepted).toBe(true);
    expect(invoice).toMatchObject({
      customerId: customer, customerName: 'Ada', quoteId: String(quote.id),
      subtotalCents: 9000, taxCents: 743, totalCents: 9743, paidCents: 0, balanceCents: 9743, notes: 'quote note',
    });
    expect(invoice.lines).toHaveLength(1);
    expect(invoice.lines[0]).toMatchObject({ description: 'Fix', quantity: 1.5, unitPriceCents: 6000, lineTotalCents: 9000, position: 1 });
    expect((await h.adapter.getQuoteById(String(quote.id))).status).toBe('accepted');
    expect(events('invoice.created')).toHaveLength(1);
    expect(JSON.parse(events('quote.accepted')[0].payload)).toMatchObject({ id: String(quote.id), invoiceId: invoice.id });
  });

  it('refuses to convert a quote twice and leaves one invoice and no burned number', async () => {
    const quote = await quoteFor();
    const source = { kind: 'quote' as const, quoteId: String(quote.id) };
    await h.adapter.createInvoice({ ...base, source });
    await expect(h.adapter.createInvoice({ ...base, source })).rejects.toMatchObject({ code: 'QUOTE_ALREADY_INVOICED' });
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM invoices').get()).toEqual({ n: 1 });
    expect((await create()).number).toBe(2);
    expect(events('quote.accepted')).toHaveLength(1);
  });

  it('does not emit quote.accepted for a quote that was already accepted', async () => {
    const quote = await quoteFor();
    await h.adapter.updateQuoteStatus(String(quote.id), 'accepted');
    const { quoteAccepted } = await h.adapter.createInvoice({ ...base, source: { kind: 'quote', quoteId: String(quote.id) } });
    expect(quoteAccepted).toBe(false);
    expect(events('quote.accepted')).toHaveLength(0);
  });

  it('refuses quotes that are rejected, expired or missing', async () => {
    const rejected = await quoteFor();
    await h.adapter.updateQuoteStatus(String(rejected.id), 'rejected');
    const expired = await quoteFor({ expiresAt: NOW - 1 });
    for (const q of [rejected, expired]) {
      await expect(h.adapter.createInvoice({ ...base, source: { kind: 'quote', quoteId: String(q.id) } })).rejects.toBeInstanceOf(ConflictError);
    }
    await expect(h.adapter.createInvoice({ ...base, source: { kind: 'quote', quoteId: 'missing' } })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('moves draft to partly_paid to paid and emits invoice.paid once', async () => {
    const inv = await create(10_000, { status: 'draft' });
    const first = await pay(inv.id, 2_500);
    expect(first.invoice).toMatchObject({ status: 'partly_paid', paidCents: 2_500, balanceCents: 7_500 });
    expect(first.paidInFull).toBe(false);
    expect(events('invoice.paid')).toHaveLength(0);

    const second = await pay(inv.id, 7_500);
    expect(second.invoice).toMatchObject({ status: 'paid', paidCents: 10_000, balanceCents: 0 });
    expect(second.paidInFull).toBe(true);
    expect(events('invoice.paid')).toHaveLength(1);
    expect((await h.adapter.getInvoice(inv.id))?.payments.map((p) => p.amountCents)).toEqual([2_500, 7_500]);
    await expect(pay(inv.id, 1)).rejects.toMatchObject({ code: 'INVOICE_PAID' });
  });

  it('refuses over-payment and malformed amounts, changing nothing', async () => {
    const inv = await create(10_000);
    await pay(inv.id, 4_000);
    await expect(pay(inv.id, 6_001)).rejects.toBeInstanceOf(ValidationError);
    for (const bad of [0, -5, 10.5, Number.NaN]) {
      await expect(pay(inv.id, bad)).rejects.toBeInstanceOf(ValidationError);
    }
    await expect(pay('missing', 1)).rejects.toBeInstanceOf(NotFoundError);
    expect(await h.adapter.getInvoice(inv.id)).toMatchObject({ paidCents: 4_000, payments: [expect.anything()] });
  });

  it('cannot overpay with two payments that each fit alone', async () => {
    const inv = await create(10_000);
    const results = await Promise.allSettled([pay(inv.id, 6_000), pay(inv.id, 6_000)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await h.adapter.getInvoice(inv.id))?.paidCents).toBe(6_000);
  });

  it('voids only an unpaid invoice, audits through events, and refuses payment on a void one', async () => {
    const paid = await create();
    await pay(paid.id, 1);
    await expect(h.adapter.voidInvoice(paid.id)).rejects.toMatchObject({ code: 'INVOICE_HAS_PAYMENTS' });

    const open = await create();
    expect((await h.adapter.voidInvoice(open.id)).status).toBe('void');
    expect(events('invoice.voided')).toHaveLength(1);
    await expect(pay(open.id, 1)).rejects.toMatchObject({ code: 'INVOICE_VOID' });
    await expect(h.adapter.voidInvoice(open.id)).rejects.toMatchObject({ code: 'INVOICE_VOID' });
    await expect(h.adapter.voidInvoice('missing')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('marks overdue only sent or part-paid invoices past due with a balance, and is idempotent', async () => {
    const sent = await create(10_000, { dueDate: '2026-01-10' });
    const part = await create(10_000, { dueDate: '2026-01-10' });
    await pay(part.id, 100);
    const draft = await create(10_000, { dueDate: '2026-01-10', status: 'draft' });
    const dueToday = await create(10_000, { dueDate: '2026-02-01' });
    const settled = await create(10_000, { dueDate: '2026-01-10' });
    await pay(settled.id, 10_000);

    expect(await h.adapter.markInvoicesOverdue('2026-02-01')).toBe(2);
    expect(await h.adapter.markInvoicesOverdue('2026-02-01')).toBe(0);
    const status = async (id: string) => (await h.adapter.getInvoice(id))?.status;
    expect([await status(sent.id), await status(part.id)]).toEqual(['overdue', 'overdue']);
    expect([await status(draft.id), await status(dueToday.id), await status(settled.id)]).toEqual(['draft', 'sent', 'paid']);

    const resumed = await pay(sent.id, 5_000);
    expect(resumed.invoice.status).toBe('partly_paid');
    expect(await h.adapter.markInvoicesOverdue('2026-02-01')).toBe(1);
  });

  it('counts a cash invoice payment in the open drawer session expected cash, and a card one not', async () => {
    const session = await h.adapter.openDrawerSession({ registerId: MAIN_REGISTER, openingFloat: 100 });
    const sessionId = String(session.id);
    await h.adapter.createOrder({ subtotal: 10, total: 10, paymentMethod: 'Cash', drawerSessionId: sessionId });
    const inv = await create(10_000);

    await pay(inv.id, 2_550, { method: 'cash', registerId: MAIN_REGISTER, drawerSessionId: sessionId });
    await pay(inv.id, 1_000, { method: 'card', registerId: MAIN_REGISTER });
    await pay(inv.id, 500, { method: 'cash' });

    expect(await h.adapter.getExpectedDrawerCash(sessionId)).toBe(135.5);
    expect(await h.adapter.getExpectedDrawerCash('missing')).toBe(0);
  });

  it('lists with a status filter and pagination, newest number first', async () => {
    const a = await create();
    const b = await create(5_000, { status: 'draft' });
    await create();
    await h.adapter.voidInvoice(a.id);

    const page = await h.adapter.listInvoices({}, 2, 0);
    expect(page.total).toBe(3);
    expect(page.invoices.map((i) => i.number)).toEqual([3, 2]);
    expect((await h.adapter.listInvoices({}, 2, 2)).invoices.map((i) => i.number)).toEqual([1]);
    expect((await h.adapter.listInvoices({ status: 'draft' }, 10, 0)).invoices.map((i) => i.id)).toEqual([b.id]);
    expect((await h.adapter.listInvoices({ status: 'void' }, 10, 0)).total).toBe(1);
    expect((await h.adapter.listInvoices({ number: 2 }, 10, 0)).invoices.map((i) => i.number)).toEqual([2]);
    expect(await h.adapter.getInvoice('missing')).toBeNull();
  });

  it('survives deleting the customer, the quote and the order it points at', async () => {
    const customer = String((await h.adapter.createCustomer({ name: 'Bo', email: 'bo@example.com' })).id);
    const quote = await quoteFor({ customerId: customer });
    const { invoice } = await h.adapter.createInvoice({ ...base, source: { kind: 'quote', quoteId: String(quote.id) } });
    const order = await h.adapter.createOrder({ subtotal: 10, total: 10, paymentMethod: 'Card' });
    await pay(invoice.id, 1_000);
    h.db.prepare('UPDATE invoice_payments SET order_id = ? WHERE invoice_id = ?').run(String(order.id), invoice.id);

    h.db.prepare('DELETE FROM order_items').run();
    h.db.prepare('DELETE FROM orders').run();
    expect(await h.adapter.permanentDeleteCustomer(customer)).toBe(true);

    const after = await h.adapter.getInvoice(invoice.id);
    expect(after).toMatchObject({ customerId: null, quoteId: null, paidCents: 1_000, totalCents: 9_743 });
    expect(after?.payments[0].orderId).toBeNull();
    expect(after?.lines).toHaveLength(1);
  });

  it('survives archiving a customer and deleting a customer outright', async () => {
    const archived = String((await h.adapter.createCustomer({ name: 'Cy', email: 'cy@example.com' })).id);
    const plain = String((await h.adapter.createCustomer({ name: 'Di', email: 'di@example.com' })).id);
    const quote = await quoteFor({ customerId: archived });
    const { invoice } = await h.adapter.createInvoice({ ...base, source: { kind: 'quote', quoteId: String(quote.id) } });
    const second = await h.adapter.createInvoice({
      ...linesInvoice(1_000),
      source: { kind: 'lines', customerId: plain, lines: [{ description: 'x', quantity: 1, unitPriceCents: 1_000, lineTotalCents: 1_000 }], subtotalCents: 1_000, taxCents: 0, totalCents: 1_000 },
    });
    const admin = await seedUser(h.adapter, 'archiver@example.com');

    await h.adapter.archiveCustomer(archived, admin, 'test');
    expect(await h.adapter.deleteCustomer(plain)).toBe(true);
    expect((await h.adapter.getInvoice(invoice.id))?.customerId).toBeNull();
    expect((await h.adapter.getInvoice(second.invoice.id))?.customerId).toBeNull();
  });
});
