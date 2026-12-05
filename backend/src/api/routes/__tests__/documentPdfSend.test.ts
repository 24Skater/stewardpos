import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Readable } from 'stream';

/**
 * PDF download and email send for invoices and quotes, adapter and mailer mocked. What is proven: the
 * response is a real PDF, status moves to `sent` only on a delivered email, void is refused, a customer
 * without an email is a 422, the permission split holds, and sends are audited.
 */
const getUserByEmail = vi.fn();
const getInvoice = vi.fn();
const getQuoteById = vi.fn();
const getCustomerById = vi.fn();
const markInvoiceSent = vi.fn();
const updateQuoteStatus = vi.fn();
const getSettings = vi.fn();
const getMessageTemplates = vi.fn();
const createAuditLog = vi.fn();
const sendEmail = vi.fn();
const storageGet = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail, getInvoice, getQuoteById, getCustomerById, markInvoiceSent, updateQuoteStatus,
      getSettings, getMessageTemplates, createAuditLog,
    }),
  },
}));
vi.mock('../../../services/email', () => ({ sendEmail }));
vi.mock('../../../storage', async (orig) => ({
  ...(await orig<typeof import('../../../storage')>()),
  storage: () => ({ get: storageGet }),
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const ID = '11111111-1111-4111-8111-111111111111';
const INVOICE = {
  id: ID, number: 7, displayNumber: 'INV-000007', customerId: 'c1', customerName: 'Ada', quoteId: null,
  status: 'draft', issueDate: '2026-01-01', dueDate: '2026-01-31', subtotalCents: 8000, taxCents: 800,
  totalCents: 8800, paidCents: 1000, balanceCents: 7800, notes: 'Thanks', createdAt: 1,
  lines: [{ id: 'l1', position: 0, serviceId: null, productId: null, variantId: null, modifierOptionIds: null, notes: null,
    description: 'Repair', quantity: 2, unitPriceCents: 4000, lineTotalCents: 8000 }],
  payments: [{ id: 'p1', invoiceId: ID, method: 'cash', amountCents: 1000, reference: 'R1', orderId: null, registerId: null,
    drawerSessionId: null, recordedBy: null, createdAt: 1_767_225_600_000 }],
};
const QUOTE = {
  id: 'abcdef12-0000-4000-8000-000000000000', customerId: 'c1', customerName: 'Ada', status: 'draft',
  subtotal: 90, taxTotal: 7.43, total: 97.43, notes: null, createdAt: 1_767_225_600_000, expiresAt: 1_769_904_000_000,
  items: [{ description: 'Fix', quantity: 1.5, unitPrice: 60, lineTotal: 90 }],
};
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

const auth = (permissions: Record<string, unknown> = { services: { read: true, write: true } }) => {
  getUserByEmail.mockResolvedValue({
    id: 'u1', email: 'admin@example.com', status: 'active', orgId: '00000000-0000-0000-0000-000000000001', roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Bench', systemRole: 'standard', permissions }],
  });
  return { Authorization: `Bearer ${jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' })}` };
};

beforeEach(() => {
  vi.resetAllMocks();
  getInvoice.mockResolvedValue(INVOICE);
  getQuoteById.mockResolvedValue(QUOTE);
  getCustomerById.mockResolvedValue({ id: 'c1', name: 'Ada', email: 'ada@example.com', address: '1 Main', city: 'Town', state: 'CA', zip: '90000' });
  getSettings.mockResolvedValue({ storeName: 'Bench Co', storeAddress: '9 Shop St', storeCity: 'Town', storeState: 'CA', storeZip: '90000' });
  getMessageTemplates.mockResolvedValue([]);
  createAuditLog.mockResolvedValue(undefined);
  sendEmail.mockResolvedValue({ status: 'sent', detail: 'ok' });
  markInvoiceSent.mockResolvedValue(true);
  storageGet.mockResolvedValue(null);
});

describe('GET pdf', () => {
  it('returns an invoice PDF as an attachment named for the number', async () => {
    const res = await request(app).get(`/api/invoices/${ID}/pdf`).set(auth()).buffer().parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['content-disposition']).toBe('attachment; filename="INV-000007.pdf"');
    expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    expect((res.body as Buffer).toString('latin1')).toContain(Buffer.from('78.00').toString('hex'));
  });

  it('returns a quote PDF, with a logo when the upload is a real image', async () => {
    getSettings.mockResolvedValue({ storeName: 'Bench Co', logoUrl: '/uploads/logos/logo.png' });
    storageGet.mockResolvedValue({ body: Readable.from([PNG]), contentType: 'image/png' });
    const res = await request(app).get(`/api/quotes/${QUOTE.id}/pdf`).set(auth({ services: { read: true } })).buffer().parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe('attachment; filename="Q-ABCDEF12.pdf"');
    expect(storageGet).toHaveBeenCalledWith('logos', 'logo.png');
    expect((res.body as Buffer).toString('latin1')).toContain('/Subtype /Image');
  });

  it.each([
    ['a missing invoice', () => getInvoice.mockResolvedValue(null), `/api/invoices/${ID}/pdf`],
    ['a missing quote', () => getQuoteById.mockResolvedValue(null), `/api/quotes/${QUOTE.id}/pdf`],
  ])('is a 404 for %s', async (_n, arrange, url) => {
    arrange();
    expect((await request(app).get(url).set(auth())).status).toBe(404);
  });

  it('needs services read', async () => {
    expect((await request(app).get(`/api/invoices/${ID}/pdf`).set(auth({ services: { write: true } }))).status).toBe(403);
  });
});

describe('POST invoice send', () => {
  const send = (permissions?: Record<string, unknown>) => request(app).post(`/api/invoices/${ID}/send`).set(auth(permissions));

  it('moves a draft to sent when the email was sent, and attaches the PDF', async () => {
    getInvoice.mockResolvedValueOnce(INVOICE).mockResolvedValue({ ...INVOICE, status: 'sent' });
    const res = await send();
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: ID, status: 'sent', emailStatus: 'sent', balanceDue: 78 });
    expect(markInvoiceSent).toHaveBeenCalledWith(ID);
    const message = sendEmail.mock.calls[0][0];
    expect(message).toMatchObject({ to: 'ada@example.com', template: 'invoice' });
    expect(message.subject).toBe('Invoice INV-000007');
    expect(message.attachments[0]).toMatchObject({ filename: 'INV-000007.pdf', contentType: 'application/pdf' });
    expect(message.attachments[0].content.subarray(0, 4).toString()).toBe('%PDF');
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ entity: 'invoice', entityId: ID }));
  });

  it.each(['logged', 'failed'])('leaves a draft as a draft when the email status is %s', async (status) => {
    sendEmail.mockResolvedValue({ status, detail: 'x' });
    const res = await send();
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'draft', emailStatus: status });
    expect(markInvoiceSent).not.toHaveBeenCalled();
  });

  it('reports the not-set-up reason when a hosted org has no provider', async () => {
    sendEmail.mockResolvedValue({ status: 'failed', detail: 'Email is not set up for this organization' });
    const res = await send();
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'draft',
      emailStatus: 'failed',
      emailDetail: 'Email is not set up for this organization',
    });
    expect(markInvoiceSent).not.toHaveBeenCalled();
  });

  it('sends nothing and reports suppressed when the template is switched off', async () => {
    getMessageTemplates.mockResolvedValue([{ key: 'invoice', channel: 'email', subject: 's', body: 'b', enabled: false }]);
    const res = await send();
    expect(res.body.data.emailStatus).toBe('suppressed');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('re-sends a sent invoice without touching its status', async () => {
    getInvoice.mockResolvedValue({ ...INVOICE, status: 'overdue' });
    const res = await send();
    expect(res.body.data).toMatchObject({ status: 'overdue', emailStatus: 'sent' });
    expect(markInvoiceSent).not.toHaveBeenCalled();
  });

  it('refuses a void invoice', async () => {
    getInvoice.mockResolvedValue({ ...INVOICE, status: 'void' });
    expect((await send()).status).toBe(409);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it.each([
    ['no email', { id: 'c1', name: 'Ada', email: '  ' }],
    ['no customer record', null],
  ])('is a 422 with %s', async (_n, customer) => {
    getCustomerById.mockResolvedValue(customer);
    const res = await send();
    expect(res.status).toBe(422);
    expect(res.body.message ?? res.body.error).toMatch(/email address/);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('is a 422 for an invoice with no customer', async () => {
    getInvoice.mockResolvedValue({ ...INVOICE, customerId: null });
    expect((await send()).status).toBe(422);
  });

  it('is a 404 for a missing invoice and needs services write', async () => {
    getInvoice.mockResolvedValue(null);
    expect((await send()).status).toBe(404);
    expect((await send({ services: { read: true } })).status).toBe(403);
  });
});

describe('POST quote send', () => {
  const send = () => request(app).post(`/api/quotes/${QUOTE.id}/send`).set(auth());

  it('moves a draft quote to sent on a delivered email', async () => {
    getQuoteById.mockResolvedValueOnce(QUOTE).mockResolvedValueOnce({ ...QUOTE, status: 'sent' });
    const res = await send();
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: QUOTE.id, status: 'sent', emailStatus: 'sent', total: 97.43 });
    expect(updateQuoteStatus).toHaveBeenCalledWith(QUOTE.id, 'sent');
    const message = sendEmail.mock.calls[0][0];
    expect(message).toMatchObject({ template: 'quote', subject: 'Quote Q-ABCDEF12' });
    expect(message.text).toContain('$97.43');
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ entity: 'quote' }));
  });

  it('leaves a draft quote when the email only logged', async () => {
    sendEmail.mockResolvedValue({ status: 'logged', detail: 'x' });
    const res = await send();
    expect(res.body.data).toMatchObject({ status: 'draft', emailStatus: 'logged' });
    expect(updateQuoteStatus).not.toHaveBeenCalled();
  });

  it('re-sends an accepted quote unchanged, and handles a quote with no expiry', async () => {
    getQuoteById.mockResolvedValue({ ...QUOTE, status: 'accepted', expiresAt: null });
    const res = await send();
    expect(res.body.data.status).toBe('accepted');
    expect(updateQuoteStatus).not.toHaveBeenCalled();
    expect(sendEmail.mock.calls[0][0].text).toContain('further notice');
  });

  it.each(['cancelled', 'rejected'])('refuses a %s quote', async (status) => {
    getQuoteById.mockResolvedValue({ ...QUOTE, status });
    expect((await send()).status).toBe(409);
  });

  it('is a 422 without a customer email and a 404 for a missing quote', async () => {
    getCustomerById.mockResolvedValue({ id: 'c1', name: 'Ada', email: null });
    expect((await send()).status).toBe(422);
    getQuoteById.mockResolvedValue(null);
    expect((await send()).status).toBe(404);
  });
});
