import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/** POST /api/receipts/:id/text through the real app and the real sendSms; only the SMS port is faked. */
const getUserByEmail = vi.fn();
const getOrderById = vi.fn();
const getSettings = vi.fn();
const getMessageTemplates = vi.fn();
const createMessageLog = vi.fn();
const getSmsConsent = vi.fn();
const setSmsConsent = vi.fn();
const createCustomer = vi.fn();
const send = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail, getOrderById, getSettings, getMessageTemplates, createMessageLog,
      getSmsConsent, setSmsConsent, createCustomer,
    }),
  },
}));
vi.mock('../../../sms/SmsAdapterFactory', () => ({ createSmsAdapter: () => ({ send }) }));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');
const { gsmLength } = await import('../../../sms/gsm');

const ID = '4b635206-aaaa-bbbb-cccc-000000000000';
const SALE_MS = Date.UTC(2026, 11, 6, 3, 30); // Dec 5, 10:30 PM in New York
const order = (over: Record<string, unknown> = {}) => ({
  id: ID,
  createdAt: SALE_MS,
  items: [
    { quantity: 10, nameSnapshot: 'Secret Item', lineTotal: 10 },
    { quantity: 5, nameSnapshot: 'Other', lineTotal: 10 },
  ],
  total: 28.67,
  paymentMethod: 'Zelle',
  customerName: 'Jane Doe',
  ...over,
});

const auth = () => ({
  Authorization: `Bearer ${jwt.sign({ id: 'u1', email: 'a@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' })}`,
});
const text = (phone = '(555) 123-4567') => request(app).post(`/api/receipts/${ID}/text`).set(auth()).send({ phone });
const sentBody = (): string => send.mock.calls[0][1];

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue({
    id: 'u1', email: 'a@example.com', status: 'active', orgId: '00000000-0000-0000-0000-000000000001', roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Admin', systemRole: 'admin', permissions: {} }],
  });
  getOrderById.mockResolvedValue(order());
  getSettings.mockResolvedValue({
    timezone: 'America/New_York', storeName: 'Iglesia Cristo Viene Pronto',
    providers: { sms: { provider: 'twilio', credentials: {} } },
  });
  getMessageTemplates.mockResolvedValue([]);
  createMessageLog.mockResolvedValue(undefined);
  getSmsConsent.mockResolvedValue(null);
  send.mockResolvedValue({ messageId: 'SM1' });
});

describe('POST /api/receipts/:id/text', () => {
  it('sends the fixed fields and nothing else', async () => {
    const response = await text();

    expect(response.status).toBe(200);
    expect(response.body.data.status).toBe('sent');
    expect(send).toHaveBeenCalledWith(
      '5551234567',
      'Iglesia Cristo Viene Pronto receipt #4B635206, Dec 5 10:30 PM: 15 items, total $28.67, paid Zelle. Thank you! Reply STOP to opt out.'
    );
    expect(sentBody()).not.toMatch(/Secret|Jane/);
  });

  it('writes no consent row and creates no customer', async () => {
    await text();
    expect(setSmsConsent).not.toHaveBeenCalled();
    expect(createCustomer).not.toHaveBeenCalled();
  });

  it('keeps a worst-case store name in one segment', async () => {
    getSettings.mockResolvedValue({
      timezone: 'America/New_York',
      storeName: '\u{1F600} St. Mary’s — Café {Outreach} [Fund] ~|^ Extra Long Name',
      providers: { sms: { provider: 'twilio', credentials: {} } },
    });
    getOrderById.mockResolvedValue(order({ total: 12345.67, paymentMethod: 'Cash App / Venmo / Zelle' }));

    await text();

    const body = sentBody();
    expect(gsmLength(body)).toBeLessThanOrEqual(160);
    expect(body).toMatch(/Reply STOP to opt out\.$/);
    expect(body).not.toMatch(/\u{1F600}|’|—/u);
  });

  it('refuses a $250 donation and points to email', async () => {
    getOrderById.mockResolvedValue(order({ items: [{ kind: 'donation', quantity: 1, nameSnapshot: 'Gift', lineTotal: 250 }] }));

    const response = await text();

    expect(response.status).toBe(400);
    expect(response.body.error?.message ?? response.body.message ?? JSON.stringify(response.body)).toContain(
      'Send this receipt by email: donations of $250 or more need a full acknowledgment'
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('allows a smaller donation and leaves it out of the item count', async () => {
    getOrderById.mockResolvedValue(
      order({ items: [{ quantity: 2, nameSnapshot: 'Tea', lineTotal: 5 }, { kind: 'donation', quantity: 1, nameSnapshot: 'Gift', lineTotal: 249.99 }] })
    );
    await text();
    expect(sentBody()).toContain(': 2 items,');
  });

  it('rejects a bad phone number', async () => {
    expect((await text('12345')).status).toBe(400);
  });

  it('reports suppression from the opt-out list', async () => {
    getSmsConsent.mockResolvedValue('opted_out');
    const response = await text();
    expect(response.body.data).toMatchObject({ status: 'suppressed', detail: 'This number opted out of texts' });
  });
});
