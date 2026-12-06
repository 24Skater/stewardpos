import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * Resending a receipt used to record `status: 'sent'` and reply "Receipt sent
 * to …" without anything being sent. These cover the thing that made that bad:
 * the history is what someone reads to find out whether a customer was emailed,
 * so it has to be true.
 */
const getUserByEmail = vi.fn();
const getOrderById = vi.fn();
const getSettings = vi.fn();
const logReceiptEmail = vi.fn();
const sendEmail = vi.fn();
const getMessageTemplates = vi.fn();
const createMessageLog = vi.fn();

vi.mock('../../../services/database', () => ({
  default: { getAdapter: () => ({ getUserByEmail, getOrderById, getSettings, logReceiptEmail, getMessageTemplates, createMessageLog }) },
}));
vi.mock('../../../services/email', () => ({ sendEmail }));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const ORDER = {
  id: 'ord-12345678',
  createdAt: Date.now(),
  items: [{ quantity: 2, nameSnapshot: 'Tea', size: 'Large', lineTotal: 10 }],
  subtotal: 10,
  discountTotal: 0,
  taxTotal: 0.8,
  total: 10.8,
  paymentMethod: 'Cash',
};

function token(): string {
  return jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, {
    expiresIn: '1h',
  });
}

const auth = () => ({ Authorization: `Bearer ${token()}` });
const resend = () =>
  request(app).post('/api/receipts/ord-12345678/resend').set(auth()).send({ email: 'buyer@example.com' });

/** What was written to the resend history. */
const logged = () => logReceiptEmail.mock.calls[0][0];

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue({
    id: 'u1',
    email: 'admin@example.com',
    status: 'active',
    orgId: '00000000-0000-0000-0000-000000000001',
    roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Admin', systemRole: 'admin', permissions: {} }],
  });
  getOrderById.mockResolvedValue(ORDER);
  logReceiptEmail.mockResolvedValue({});
  getMessageTemplates.mockResolvedValue([]);
  createMessageLog.mockResolvedValue(undefined);
  sendEmail.mockResolvedValue({ status: 'sent', detail: 'Delivered to the SMTP server' });
});

describe('POST /api/receipts/:id/resend', () => {
  it('actually sends, and says so', async () => {
    const response = await resend();

    expect(response.status).toBe(200);
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'buyer@example.com', subject: 'Receipt #ORD-1234' })
    );
    expect(logged().status).toBe('sent');
  });

  it('puts the totals in the message body', async () => {
    await resend();

    const { text } = sendEmail.mock.calls[0][0];
    // `nameSnapshot` is the name as sold, so a later rename cannot rewrite a
    // receipt already issued.
    expect(text).toContain('2 x Tea (Large)  $10.00');
    expect(text).toContain('Total     $10.80');
  });

  it('shows a donation on its own line above tax, with the admin note and no wording of its own', async () => {
    getSettings.mockResolvedValue({ config: { donationReceiptNote: 'No goods or services were provided in exchange.' } });
    getOrderById.mockResolvedValue({
      ...ORDER,
      subtotal: 15,
      total: 15.8,
      items: [
        ...ORDER.items,
        { kind: 'donation', quantity: 1, nameSnapshot: 'Donation', lineTotal: 5 },
      ],
    });

    await resend();

    const { text } = sendEmail.mock.calls[0][0];
    expect(text).toContain('2 x Tea (Large)  $10.00');
    expect(text).not.toContain('1 x Donation');
    expect(text.indexOf('Subtotal  $10.00')).toBeLessThan(text.indexOf('Donation  $5.00'));
    expect(text.indexOf('Donation  $5.00')).toBeLessThan(text.indexOf('Tax       $0.80'));
    expect(text).toContain('No goods or services were provided in exchange.');
  });

  it('leaves the note off when there is no donation, or none is set', async () => {
    getSettings.mockResolvedValue({ config: { donationReceiptNote: 'Thank you' } });
    await resend();
    expect(sendEmail.mock.calls[0][0].text).not.toContain('Thank you');

    getOrderById.mockResolvedValue({ ...ORDER, items: [{ kind: 'donation', quantity: 1, nameSnapshot: 'Gift', lineTotal: 5 }] });
    getSettings.mockResolvedValue({ config: {} });
    await resend();
    const { text } = sendEmail.mock.calls[1][0];
    expect(text).toContain('Gift  $5.00');
    expect(text).not.toContain('Thank you');
  });

  it('leaves out a discount line when there was no discount', async () => {
    // "Discount $0.00" invites the question of which discount, and there
    // wasn't one.
    await resend();

    expect(sendEmail.mock.calls[0][0].text).not.toContain('Discount');
  });

  it('shows the reference recorded against a custom payment type', async () => {
    getOrderById.mockResolvedValue({
      ...ORDER,
      payments: [
        { method: 'custom', tenderName: 'Check', reference: '1042' },
        { method: 'custom', tenderName: 'Venmo', reference: null },
        { method: 'cash', reference: 'ignored' },
        { method: 'custom', reference: 'R-9' },
      ],
    });
    await resend();

    const { text } = sendEmail.mock.calls[0][0];
    expect(text).toContain('Check: 1042');
    expect(text).toContain('Payment: R-9');
    expect(text).not.toContain('Venmo');
    expect(text).not.toContain('ignored');
  });

  it('reports a log-only send honestly rather than claiming delivery', async () => {
    // `console` is the default adapter. Calling a log entry a delivery is the
    // bug this replaces.
    sendEmail.mockResolvedValue({ status: 'logged', detail: 'no adapter' });

    const response = await resend();

    expect(response.status).toBe(200);
    expect(response.body.message).toMatch(/No email adapter is configured/);
    expect(response.body.data.status).toBe('logged');
  });

  it('records a log-only send as exactly that, not as sent or failed', async () => {
    // Recording it as `failed` shows a bounce that never happened to someone
    // reading the history to find out whether their customer got the receipt.
    sendEmail.mockResolvedValue({ status: 'logged', detail: 'no adapter' });

    await resend();

    expect(logged().status).toBe('logged');
  });

  it('fails loudly when the mail server refuses it', async () => {
    sendEmail.mockResolvedValue({ status: 'failed', detail: 'mailbox full' });

    const response = await resend();

    // 502, not 500: the request was fine and the server is fine, the mail
    // service is not.
    expect(response.status).toBe(502);
    expect(response.body.error).toMatch(/mailbox full/);
  });

  it('records a failure, because that is what the history is read for', async () => {
    sendEmail.mockResolvedValue({ status: 'failed', detail: 'mailbox full' });

    await resend();

    expect(logReceiptEmail).toHaveBeenCalled();
    expect(logged().status).toBe('failed');
  });

  it('404s for an order that does not exist, without sending anything', async () => {
    getOrderById.mockResolvedValue(null);

    expect((await resend()).status).toBe(404);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('uses an edited template, escaping variables in the html part', async () => {
    getMessageTemplates.mockResolvedValue([
      { key: 'receipt', channel: 'email', subject: 'Thanks {{orderId}}', body: 'Hi<b>\n{{receipt}}', enabled: true },
    ]);

    await resend();

    const sent = sendEmail.mock.calls[0][0];
    expect(sent.subject).toBe('Thanks ORD-1234');
    expect(sent.text).toContain('Hi<b>');
    expect(sent.html).toContain('Total     $10.80');
  });

  it('sends nothing and logs suppressed when the template is switched off', async () => {
    getMessageTemplates.mockResolvedValue([
      { key: 'receipt', channel: 'email', subject: 'x', body: 'y', enabled: false },
    ]);

    const response = await resend();

    expect(response.status).toBe(200);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(createMessageLog).toHaveBeenCalledWith(expect.objectContaining({ status: 'suppressed', template: 'receipt' }));
  });

  it('rejects a malformed address before sending', async () => {
    const response = await request(app)
      .post('/api/receipts/ord-12345678/resend')
      .set(auth())
      .send({ email: 'not-an-address' });

    expect(response.status).toBe(400);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe('EMV fields on an emailed receipt', () => {
  /**
   * The obligation to show the application name and the AID for a chip payment
   * is about the receipt the customer receives, not about paper. A receipt that
   * arrives by email without them falls short of the same requirement.
   */
  function resend() {
    return request(app)
      .post('/api/receipts/ord-12345678/resend')
      .set('Authorization', `Bearer ${token()}`)
      .send({ email: 'buyer@example.com' });
  }

  it('includes the required fields when the sale was paid by chip', async () => {
    getOrderById.mockResolvedValue({
      ...ORDER,
      paymentMethod: 'Card',
      cardReceipt: {
        applicationPreferredName: 'Visa Credit',
        dedicatedFileName: 'A0000000031010',
        accountType: 'credit',
      },
    });

    await resend();

    const { text } = sendEmail.mock.calls[0][0];
    expect(text).toContain('App  Visa Credit');
    expect(text).toContain('AID  A0000000031010');
    expect(text).toContain('Account  credit');
  });

  it('leaves out a field the processor did not report', async () => {
    getOrderById.mockResolvedValue({
      ...ORDER,
      paymentMethod: 'Card',
      cardReceipt: { applicationPreferredName: 'Visa Credit', dedicatedFileName: null },
    });

    await resend();

    const { text } = sendEmail.mock.calls[0][0];
    expect(text).toContain('App  Visa Credit');
    expect(text).not.toContain('AID');
  });

  it('adds nothing to a cash receipt', async () => {
    getOrderById.mockResolvedValue({ ...ORDER, cardReceipt: null });

    await resend();

    const { text } = sendEmail.mock.calls[0][0];
    expect(text).not.toContain('AID');
    expect(text).not.toContain('App  ');
  });
});

describe('receipt email parts', () => {
  it('sends the designed HTML and the text part, with the store-zone time', async () => {
    getSettings.mockResolvedValue({ storeName: 'Corner Cafe', timezone: 'America/New_York' });
    getOrderById.mockResolvedValue({ ...ORDER, createdAt: Date.UTC(2026, 11, 5, 3, 30) });
    await resend();
    const sent = sendEmail.mock.calls[0][0];
    expect(sent.html).toContain('Corner Cafe');
    expect(sent.html).toContain('10:30 PM EST');
    expect(sent.text).toContain('10:30 PM EST');
    expect(sent.text).toContain('Total');
  });

  it('still renders a shop-customised template inside the shell', async () => {
    getSettings.mockResolvedValue({ storeName: 'Corner Cafe' });
    getMessageTemplates.mockResolvedValue([
      { key: 'receipt', channel: 'email', subject: 'Thanks #{{orderId}}', body: 'Custom thanks\n{{receipt}}', enabled: true },
    ]);
    await resend();
    const sent = sendEmail.mock.calls[0][0];
    expect(sent.subject).toBe('Thanks #ORD-1234');
    expect(sent.html).toContain('Custom thanks');
    expect(sent.html).toContain('Corner Cafe');
    expect(sent.text).toContain('Custom thanks');
  });
});
