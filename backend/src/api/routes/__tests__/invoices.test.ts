import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * Invoice routes and service, with the adapter mocked. The money rules themselves (locking, caps,
 * numbering) are proven against real databases in the sqlite and integration suites; what is proven
 * here is that the server prices, that requests are validated, that the permission gate holds, that
 * a deposit is a request and not a payment, and that cash at a register reaches the drawer.
 */
const getUserByEmail = vi.fn();
const getServiceById = vi.fn();
const getQuoteById = vi.fn();
const getCustomerById = vi.fn();
const createInvoice = vi.fn();
const getInvoice = vi.fn();
const listInvoices = vi.fn();
const recordInvoicePayment = vi.fn();
const voidInvoice = vi.fn();
const markInvoicesOverdue = vi.fn();
const getRegisterById = vi.fn();
const getOpenDrawerSession = vi.fn();
const createAuditLog = vi.fn();
const getSettings = vi.fn();
const getTenderType = vi.fn();
const listTaxClasses = vi.fn();
const listTaxRates = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail, getServiceById, getQuoteById, getCustomerById, createInvoice, getInvoice, listInvoices,
      recordInvoicePayment, voidInvoice, markInvoicesOverdue, getRegisterById, getOpenDrawerSession,
      createAuditLog, getSettings, listTaxClasses, listTaxRates, getTenderType,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');
const { priceDocument } = await import('../../../services/documentPricing');
const invoicesService = await import('../../../services/invoices');

const ID = '11111111-1111-4111-8111-111111111111';
const DEFAULT_ORG = '00000000-0000-0000-0000-000000000001';
const SERVICE = { id: 's1', name: 'Repair', category: 'Bench', basePrice: 40, isActive: true };

const INVOICE = {
  id: ID, number: 7, displayNumber: 'INV-000007', customerId: null, customerName: null, quoteId: null,
  status: 'sent', issueDate: '2026-01-01', dueDate: '2026-01-31', subtotalCents: 8000, taxCents: 800,
  totalCents: 8800, paidCents: 0, balanceCents: 8800, notes: null, createdAt: 1,
};
const DETAIL = { ...INVOICE, lines: [], payments: [] };

const token = () => jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' });
const auth = () => ({ Authorization: `Bearer ${token()}` });
const actor = (permissions: Record<string, unknown>) => ({
  id: 'u1', email: 'admin@example.com', status: 'active', orgId: '00000000-0000-0000-0000-000000000001', roleIds: ['r1'],
  roles: [{ id: 'r1', name: 'Bench', systemRole: 'standard', permissions }],
});

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue(actor({ services: { read: true, write: true } }));
  getServiceById.mockResolvedValue(SERVICE);
  getQuoteById.mockResolvedValue({ id: 'q1', total: 97.43 });
  getCustomerById.mockResolvedValue({ id: 'c1' });
  createInvoice.mockResolvedValue({ invoice: DETAIL, quoteAccepted: true });
  getInvoice.mockResolvedValue(DETAIL);
  listInvoices.mockResolvedValue({ invoices: [INVOICE], total: 1 });
  recordInvoicePayment.mockImplementation(async (input) => ({
    invoice: { ...INVOICE, paidCents: input.amountCents, balanceCents: 8800 - input.amountCents, status: 'partly_paid' },
    payment: {
      id: 'p1', invoiceId: ID, method: input.method, amountCents: input.amountCents, reference: input.reference,
      tenderTypeId: input.tenderTypeId ?? null, tenderName: input.tenderName ?? null,
      orderId: null, registerId: input.registerId, drawerSessionId: input.drawerSessionId, recordedBy: null, createdAt: 2,
    },
    paidInFull: false,
  }));
  voidInvoice.mockResolvedValue({ ...INVOICE, status: 'void' });
  markInvoicesOverdue.mockResolvedValue(2);
  getRegisterById.mockResolvedValue({ id: 'r9', orgId: DEFAULT_ORG, status: 'active', displayCode: 'REG-9', acceptsCash: true });
  getOpenDrawerSession.mockResolvedValue({ id: 'ds1' });
  createAuditLog.mockResolvedValue({});
  getSettings.mockResolvedValue({ taxRateDefault: 0.1, timezone: 'America/New_York' });
  listTaxClasses.mockResolvedValue([]);
  listTaxRates.mockResolvedValue([]);
});

describe('permissions', () => {
  it('needs services.read to read and services.write to change anything', async () => {
    getUserByEmail.mockResolvedValue(actor({ services: { read: true, write: false } }));
    expect((await request(app).get('/api/invoices').set(auth())).status).toBe(200);
    expect((await request(app).post(`/api/invoices/${ID}/payments`).set(auth()).send({ method: 'cash', amountCents: 1 })).status).toBe(403);
    expect((await request(app).post(`/api/invoices/${ID}/void`).set(auth())).status).toBe(403);
    expect((await request(app).post('/api/invoices').set(auth()).send({ items: [{ serviceId: 's1', quantity: 1 }] })).status).toBe(403);
    expect((await request(app).post('/api/invoices/from-quote').set(auth()).send({ quoteId: ID })).status).toBe(403);

    getUserByEmail.mockResolvedValue(actor({}));
    expect((await request(app).get('/api/invoices').set(auth())).status).toBe(403);
    expect((await request(app).get('/api/invoices')).status).toBe(401);
  });
});

describe('reading', () => {
  it('lists in dollars with pagination meta and passes the status filter through', async () => {
    const res = await request(app).get('/api/invoices?status=overdue&limit=10&offset=0').set(auth());
    expect(res.status).toBe(200);
    expect(listInvoices).toHaveBeenCalledWith({ status: 'overdue' }, 10, 0);
    expect(res.body.data[0]).toMatchObject({ displayNumber: 'INV-000007', total: 88, paid: 0, balanceDue: 88, taxTotal: 8 });
    expect(res.body.meta).toEqual({ total: 1, limit: 10, offset: 0, hasMore: false });
    expect((await request(app).get('/api/invoices?status=bogus').set(auth())).status).toBe(400);
  });

  it('returns detail with lines, payments and the balance, and 404s a missing invoice', async () => {
    getInvoice.mockResolvedValueOnce({
      ...DETAIL,
      paidCents: 2000,
      balanceCents: 6800,
      lines: [{ id: 'l1', position: 1, serviceId: 's1', productId: null, variantId: null, modifierOptionIds: null, notes: null, description: 'Repair', quantity: 2, unitPriceCents: 4000, lineTotalCents: 8000 }],
      payments: [{ id: 'p1', invoiceId: ID, method: 'cash', amountCents: 2000, reference: null, orderId: null, registerId: null, drawerSessionId: null, recordedBy: null, createdAt: 3 }],
    });
    const res = await request(app).get(`/api/invoices/${ID}`).set(auth());
    expect(res.body.data.balanceDue).toBe(68);
    expect(res.body.data.lines[0]).toMatchObject({ unitPrice: 40, lineTotal: 80, quantity: 2 });
    expect(res.body.data.payments[0]).toMatchObject({ method: 'cash', amount: 20 });

    getInvoice.mockResolvedValueOnce(null);
    expect((await request(app).get(`/api/invoices/${ID}`).set(auth())).status).toBe(404);
    expect((await request(app).get('/api/invoices/not-a-uuid').set(auth())).status).toBe(400);
  });
});

describe('standalone invoice', () => {
  it('prices on the server exactly like priceDocument and ignores client figures', async () => {
    const res = await request(app).post('/api/invoices').set(auth()).send({
      customerId: '22222222-2222-4222-8222-222222222222',
      items: [{ serviceId: 's1', quantity: 2, unitPrice: 0.01, lineTotal: 0.02 }],
      total: 0.02, subtotal: 0.02, taxTotal: 0, status: 'draft', dueDays: 14,
    });
    expect(res.status).toBe(201);

    const expected = await priceDocument([{ serviceId: 's1', quantity: 2 }]);
    const arg = createInvoice.mock.calls[0][0];
    expect(arg.source).toMatchObject({
      kind: 'lines',
      customerId: '22222222-2222-4222-8222-222222222222',
      subtotalCents: Math.round(expected.subtotal * 100),
      taxCents: Math.round(expected.taxTotal * 100),
      totalCents: Math.round(expected.total * 100),
    });
    expect(arg.source.totalCents).toBe(8800);
    expect(arg.source.lines[0]).toMatchObject({ serviceId: 's1', unitPriceCents: 4000, lineTotalCents: 8000, quantity: 2 });
    expect(arg.status).toBe('draft');
    expect(arg.dueDate > arg.issueDate).toBe(true);
    expect(createAuditLog).toHaveBeenCalled();
  });

  it('rejects open prices, a line with neither product nor service, and an unknown customer', async () => {
    const post = (body: unknown) => request(app).post('/api/invoices').set(auth()).send(body);
    expect((await post({ items: [{ serviceId: 's1', quantity: 1, openPriceCents: 5 }] })).status).toBe(400);
    expect((await post({ items: [{ quantity: 1 }] })).status).toBe(400);
    expect((await post({ items: [] })).status).toBe(400);
    expect((await post({ items: [{ serviceId: 's1', quantity: 1 }], dueDate: '2000-01-01' })).status).toBe(400);
    getCustomerById.mockResolvedValueOnce(null);
    expect((await post({ customerId: ID, items: [{ serviceId: 's1', quantity: 1 }] })).status).toBe(404);
    expect(createInvoice).not.toHaveBeenCalled();
  });
});

describe('quote acceptance', () => {
  it('converts and returns the deposit due without recording a payment', async () => {
    const res = await request(app).post('/api/invoices/from-quote').set(auth()).send({ quoteId: ID, depositCents: 2500, dueDays: 10 });
    expect(res.status).toBe(201);
    expect(res.body.data.depositDue).toBe(25);
    expect(res.body.data.invoice.displayNumber).toBe('INV-000007');
    expect(createInvoice.mock.calls[0][0].source).toEqual({ kind: 'quote', quoteId: ID });
    expect(recordInvoicePayment).not.toHaveBeenCalled();
  });

  it('refuses a deposit above the quote total before creating anything', async () => {
    const res = await request(app).post('/api/invoices/from-quote').set(auth()).send({ quoteId: ID, depositCents: 9744 });
    expect(res.status).toBe(400);
    expect(createInvoice).not.toHaveBeenCalled();
  });

  it('returns 0 due when no deposit is asked for, and 404s a missing quote', async () => {
    expect((await request(app).post('/api/invoices/from-quote').set(auth()).send({ quoteId: ID })).body.data.depositDue).toBe(0);
    getQuoteById.mockResolvedValueOnce(null);
    expect((await request(app).post('/api/invoices/from-quote').set(auth()).send({ quoteId: ID, depositCents: 1 })).status).toBe(404);
  });
});

describe('payments', () => {
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    request(app).post(`/api/invoices/${ID}/payments`).set(auth()).set(headers).send(body);

  it('records a zelle or card payment in cents with its reference', async () => {
    const res = await post({ method: 'zelle', amountCents: 1234, reference: 'ZL-1' });
    expect(res.status).toBe(201);
    expect(recordInvoicePayment).toHaveBeenCalledWith(expect.objectContaining({ invoiceId: ID, method: 'zelle', amountCents: 1234, reference: 'ZL-1', registerId: null, drawerSessionId: null }));
    expect(res.body.data.payment.amount).toBe(12.34);
    expect(res.body.data.invoice.status).toBe('partly_paid');
  });

  it('rejects store credit and gift cards, fractional and non-positive cents', async () => {
    expect((await post({ method: 'gift_card', amountCents: 100, reference: 'X' })).status).toBe(400);
    expect((await post({ method: 'store_credit', amountCents: 100, reference: 'X' })).status).toBe(400);
    expect((await post({ method: 'cash', amountCents: 10.5 })).status).toBe(400);
    expect((await post({ method: 'cash', amountCents: 0 })).status).toBe(400);
    expect((await post({ method: 'bitcoin', amountCents: 5 })).status).toBe(400);
    expect(recordInvoicePayment).not.toHaveBeenCalled();
  });

  it('404s a missing invoice before touching the adapter payment path', async () => {
    getInvoice.mockResolvedValueOnce(null);
    expect((await post({ method: 'cash', amountCents: 5 })).status).toBe(404);
    expect(recordInvoicePayment).not.toHaveBeenCalled();
  });

  it('attaches cash taken at a register to its open drawer session', async () => {
    const res = await post({ method: 'cash', amountCents: 2550 }, { 'X-Register-Id': 'r9' });
    expect(res.status).toBe(201);
    expect(recordInvoicePayment).toHaveBeenCalledWith(expect.objectContaining({ method: 'cash', registerId: 'r9', drawerSessionId: 'ds1' }));
  });

  it('records cash at a register with no open drawer, but with no session', async () => {
    getOpenDrawerSession.mockResolvedValueOnce(null);
    await post({ method: 'cash', amountCents: 100 }, { 'X-Register-Id': 'r9' });
    expect(recordInvoicePayment).toHaveBeenCalledWith(expect.objectContaining({ registerId: 'r9', drawerSessionId: null }));
  });

  it('attaches a card payment at a register to its open drawer session, for the tender breakdown', async () => {
    await post({ method: 'card', amountCents: 100 }, { 'X-Register-Id': 'r9' });
    expect(recordInvoicePayment).toHaveBeenCalledWith(expect.objectContaining({ method: 'card', registerId: 'r9', drawerSessionId: 'ds1' }));
  });

  it('refuses cash at a register that does not take it, and never guesses a register', async () => {
    getRegisterById.mockResolvedValueOnce({ id: 'r9', orgId: DEFAULT_ORG, status: 'active', displayCode: 'REG-9', acceptsCash: false });
    expect((await post({ method: 'cash', amountCents: 100 }, { 'X-Register-Id': 'r9' })).status).toBe(409);
    await post({ method: 'cash', amountCents: 100 });
    expect(getOpenDrawerSession).not.toHaveBeenCalled();
    expect(recordInvoicePayment).toHaveBeenCalledTimes(1);
  });

  describe('a shop-defined payment type', () => {
    const TYPE = '22222222-2222-4222-8222-222222222222';
    const venmo = { id: TYPE, name: 'Venmo', enabled: true, sortOrder: 1, referenceMode: 'optional', referenceLabel: 'Handle' };
    beforeEach(() => getTenderType.mockResolvedValue(venmo));

    it('records the type id and a name snapshot with a trimmed reference', async () => {
      const res = await post({ method: 'custom', tenderTypeId: TYPE, amountCents: 500, reference: '  @shop ' });
      expect(res.status).toBe(201);
      expect(recordInvoicePayment).toHaveBeenCalledWith(expect.objectContaining({ method: 'custom', tenderTypeId: TYPE, tenderName: 'Venmo', reference: '@shop' }));
      expect(res.body.data.payment).toMatchObject({ method: 'custom', tenderTypeId: TYPE, tenderName: 'Venmo', reference: '@shop' });
    });

    it('stores no reference when the type takes none or the box is blank', async () => {
      await post({ method: 'custom', tenderTypeId: TYPE, amountCents: 500, reference: '' });
      expect(recordInvoicePayment).toHaveBeenLastCalledWith(expect.objectContaining({ reference: null }));
      getTenderType.mockResolvedValue({ ...venmo, referenceMode: 'none' });
      await post({ method: 'custom', tenderTypeId: TYPE, amountCents: 500, reference: 'ignored' });
      expect(recordInvoicePayment).toHaveBeenLastCalledWith(expect.objectContaining({ reference: null }));
    });

    it('refuses a missing reference the type requires, and a reference over 64 characters', async () => {
      getTenderType.mockResolvedValue({ ...venmo, referenceMode: 'required', referenceLabel: 'Check #' });
      const blank = await post({ method: 'custom', tenderTypeId: TYPE, amountCents: 500 });
      expect(blank.status).toBe(400);
      expect(blank.body.error).toContain('Venmo needs Check #');
      expect((await post({ method: 'custom', tenderTypeId: TYPE, amountCents: 500, reference: 'x'.repeat(65) })).status).toBe(400);
      expect(recordInvoicePayment).not.toHaveBeenCalled();
    });

    it('refuses an unknown or other-org type (not found), a disabled one, and a custom payment with no type', async () => {
      getTenderType.mockResolvedValueOnce(null);
      expect((await post({ method: 'custom', tenderTypeId: TYPE, amountCents: 500 })).status).toBe(400);
      getTenderType.mockResolvedValueOnce({ ...venmo, enabled: false });
      expect((await post({ method: 'custom', tenderTypeId: TYPE, amountCents: 500 })).status).toBe(400);
      expect((await post({ method: 'custom', amountCents: 500 })).status).toBe(400);
      expect(recordInvoicePayment).not.toHaveBeenCalled();
    });
  });

  it('audits the payment', async () => {
    await post({ method: 'other', amountCents: 100 });
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ entity: 'invoice', entityId: ID }));
  });
});

describe('void', () => {
  it('voids and audits, and 404s a missing invoice', async () => {
    const res = await request(app).post(`/api/invoices/${ID}/void`).set(auth());
    expect(res.body.data.status).toBe('void');
    expect(createAuditLog).toHaveBeenCalled();
    getInvoice.mockResolvedValueOnce(null);
    expect((await request(app).post(`/api/invoices/${ID}/void`).set(auth())).status).toBe(404);
  });
});

describe('overdue job and dates', () => {
  it("runs against the store's local date", async () => {
    // 03:00 UTC on 1 March is still 28 February in New York.
    expect(await invoicesService.markOverdue(Date.UTC(2026, 2, 1, 3))).toBe(2);
    expect(markInvoicesOverdue).toHaveBeenCalledWith('2026-02-28');
  });

  it('falls back to UTC for an unknown timezone', async () => {
    getSettings.mockResolvedValue({ timezone: 'Not/AZone' });
    expect(await invoicesService.storeToday(Date.UTC(2026, 2, 1, 3))).toBe('2026-03-01');
  });

  it('adds days across month ends', () => {
    expect(invoicesService.addDays('2026-01-31', 30)).toBe('2026-03-02');
    expect(invoicesService.addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
});
