import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * Service catalog and quote routes.
 *
 * Quotes are money, and both sit behind the `services` permission — including
 * quotes, which is worth pinning down: a quote is priced service work, so the
 * people who may sell services are the people who may quote for it.
 */
const getUserByEmail = vi.fn();
const getAllServices = vi.fn();
const getServiceById = vi.fn();
const createService = vi.fn();
const updateService = vi.fn();
const deleteService = vi.fn();
const getAllQuotes = vi.fn();
const getQuoteById = vi.fn();
const getQuotesByCustomer = vi.fn();
const createQuote = vi.fn();
const updateQuote = vi.fn();
const updateQuoteStatus = vi.fn();
const deleteQuote = vi.fn();
const createAuditLog = vi.fn();
const getProductById = vi.fn();
const getSettings = vi.fn();
const listTaxClasses = vi.fn();
const listTaxRates = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail,
      getAllServices,
      getServiceById,
      createService,
      updateService,
      deleteService,
      getAllQuotes,
      getQuoteById,
      getQuotesByCustomer,
      createQuote,
      updateQuote,
      updateQuoteStatus,
      deleteQuote,
      createAuditLog,
      getProductById,
      getSettings,
      listTaxClasses,
      listTaxRates,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const SERVICE = { id: 's1', name: 'Repair', category: 'Bench', basePrice: 40, isActive: true };
const QUOTE = { id: 'q1', total: 80, status: 'draft', items: [] };

// Lines name what is sold; the server prices them (2 x 40.00 at 10% tax).
const QUOTE_BODY = {
  items: [{ serviceId: 's1', quantity: 2 }],
};
const PRICED_80 = { subtotal: 80, taxTotal: 8, total: 88 };

function token(): string {
  return jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, {
    expiresIn: '1h',
  });
}

function actor(permissions: Record<string, unknown>) {
  return {
    id: 'u1',
    email: 'admin@example.com',
    status: 'active',
    orgId: '00000000-0000-0000-0000-000000000001',
    roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Bench', systemRole: 'standard', permissions }],
  };
}

const auth = () => ({ Authorization: `Bearer ${token()}` });

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue(actor({ services: { read: true, write: true, delete: true } }));
  getAllServices.mockResolvedValue([SERVICE]);
  getServiceById.mockResolvedValue(SERVICE);
  createService.mockResolvedValue(SERVICE);
  updateService.mockResolvedValue(SERVICE);
  deleteService.mockResolvedValue(true);
  getAllQuotes.mockResolvedValue([QUOTE]);
  getQuoteById.mockResolvedValue(QUOTE);
  getQuotesByCustomer.mockResolvedValue([QUOTE]);
  createQuote.mockResolvedValue(QUOTE);
  updateQuote.mockResolvedValue(QUOTE);
  updateQuoteStatus.mockResolvedValue({ ...QUOTE, status: 'sent' });
  deleteQuote.mockResolvedValue(true);
  createAuditLog.mockResolvedValue({});
  getProductById.mockResolvedValue({ id: 'p1', name: 'Gasket', basePrice: 5, variants: [] });
  getSettings.mockResolvedValue({ taxRateDefault: 0.1 });
  listTaxClasses.mockResolvedValue([]);
  listTaxRates.mockResolvedValue([]);
});

describe('services', () => {
  it('lists them', async () => {
    const response = await request(app).get('/api/services').set(auth());

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
  });

  it('returns one', async () => {
    expect((await request(app).get('/api/services/s1').set(auth())).body.data.id).toBe('s1');
  });

  it('404s for one that does not exist', async () => {
    getServiceById.mockResolvedValue(null);

    expect((await request(app).get('/api/services/nope').set(auth())).status).toBe(404);
  });

  it('creates one', async () => {
    const response = await request(app)
      .post('/api/services')
      .set(auth())
      .send({ name: 'Repair', category: 'Bench', basePrice: 40 });

    expect(response.status).toBe(201);
  });

  it('requires a category, which the column does not default', async () => {
    const response = await request(app).post('/api/services').set(auth()).send({ name: 'Repair' });

    expect(response.status).toBe(400);
    expect(createService).not.toHaveBeenCalled();
  });

  it('rejects a negative price', async () => {
    const response = await request(app)
      .post('/api/services')
      .set(auth())
      .send({ name: 'Repair', category: 'Bench', basePrice: -1 });

    expect(response.status).toBe(400);
  });

  it('rejects an unknown unit type', async () => {
    const response = await request(app)
      .post('/api/services')
      .set(auth())
      .send({ name: 'Repair', category: 'Bench', unitType: 'per_fortnight' });

    expect(response.status).toBe(400);
  });

  it('updates one', async () => {
    await request(app).put('/api/services/s1').set(auth()).send({ basePrice: 50 });

    expect(updateService).toHaveBeenCalledWith('s1', expect.objectContaining({ basePrice: 50 }));
  });

  it('needs services.delete to remove one', async () => {
    getUserByEmail.mockResolvedValue(actor({ services: { read: true, write: true, delete: false } }));

    expect((await request(app).delete('/api/services/s1').set(auth())).status).toBe(403);
  });
});

describe('quotes', () => {
  it('lists them', async () => {
    expect((await request(app).get('/api/quotes').set(auth())).body.data).toHaveLength(1);
  });

  it('finds those belonging to a customer', async () => {
    await request(app).get('/api/quotes/customer/c1').set(auth());

    expect(getQuotesByCustomer).toHaveBeenCalledWith('c1');
  });

  it('is not confused by the customer route preceding /:id', async () => {
    // `/customer/:customerId` is declared before `/:id`; reversed, a lookup for
    // a customer's quotes would be read as a quote whose id is "customer".
    await request(app).get('/api/quotes/customer/c1').set(auth());

    expect(getQuoteById).not.toHaveBeenCalled();
  });

  it('creates one', async () => {
    const response = await request(app).post('/api/quotes').set(auth()).send(QUOTE_BODY);

    expect(response.status).toBe(201);
  });

  it('stores the server-priced figures and ignores client prices and totals', async () => {
    const response = await request(app)
      .post('/api/quotes')
      .set(auth())
      .send({
        items: [{ serviceId: 's1', quantity: 2, unitPrice: 0.01, lineTotal: 0.02 }],
        subtotal: 0.02,
        taxTotal: 0,
        total: 0.02,
      });

    expect(response.status).toBe(201);
    const stored = createQuote.mock.calls[0][0];
    expect(stored).toMatchObject(PRICED_80);
    expect(stored.items).toEqual([
      { serviceId: 's1', description: 'Repair', quantity: 2, unitPrice: 40, lineTotal: 80 },
    ]);
  });

  it('keeps a client description as display text without letting it change the price', async () => {
    await request(app)
      .post('/api/quotes')
      .set(auth())
      .send({ items: [{ serviceId: 's1', quantity: 1, description: 'Repair - Main Hall' }] });

    expect(createQuote.mock.calls[0][0].items[0]).toMatchObject({ description: 'Repair - Main Hall', lineTotal: 40 });
  });

  it('prices a product and a service together and keeps the product line ids', async () => {
    await request(app)
      .post('/api/quotes')
      .set(auth())
      .send({ items: [{ productId: 'p1', quantity: 2, notes: 'boxed' }, { serviceId: 's1', quantity: 1 }] });

    const stored = createQuote.mock.calls[0][0];
    expect(stored).toMatchObject({ subtotal: 50, taxTotal: 5, total: 55 });
    expect(stored.items[0]).toMatchObject({ productId: 'p1', notes: 'boxed', unitPrice: 5, lineTotal: 10 });
    expect(stored.items[1]).toMatchObject({ serviceId: 's1', lineTotal: 40 });
  });

  it.each([
    ['an open price', { items: [{ productId: 'p1', quantity: 1, openPriceCents: 1 }] }],
    ['a gift card', { ...QUOTE_BODY, giftCards: [{ amountCents: 5000 }] }],
    ['a line with neither product nor service', { items: [{ quantity: 1 }] }],
    ['a line with both product and service', { items: [{ productId: 'p1', serviceId: 's1', quantity: 1 }] }],
    ['modifiers on a service', { items: [{ serviceId: 's1', quantity: 1, modifierOptionIds: ['o1'] }] }],
  ])('refuses %s', async (_name, body) => {
    const response = await request(app).post('/api/quotes').set(auth()).send(body);

    expect(response.status).toBe(400);
    expect(createQuote).not.toHaveBeenCalled();
  });

  it('refuses a line for a service that does not exist', async () => {
    getServiceById.mockResolvedValue(null);

    expect((await request(app).post('/api/quotes').set(auth()).send(QUOTE_BODY)).status).toBe(400);
    expect(createQuote).not.toHaveBeenCalled();
  });

  it('refuses a quote with no lines', async () => {
    // An empty quote has nothing to price and nothing to accept.
    const response = await request(app)
      .post('/api/quotes')
      .set(auth())
      .send({ ...QUOTE_BODY, items: [] });

    expect(response.status).toBe(400);
    expect(createQuote).not.toHaveBeenCalled();
  });

  it('refuses a zero quantity line', async () => {
    const response = await request(app)
      .post('/api/quotes')
      .set(auth())
      .send({ ...QUOTE_BODY, items: [{ serviceId: 's1', quantity: 0 }] });

    expect(response.status).toBe(400);
  });

  it('accepts a fractional quantity, for hourly work', async () => {
    const response = await request(app)
      .post('/api/quotes')
      .set(auth())
      .send({ ...QUOTE_BODY, items: [{ serviceId: 's1', quantity: 0.5 }] });

    expect(response.status).toBe(201);
    expect(createQuote).toHaveBeenCalledWith(
      expect.objectContaining({ subtotal: 20, taxTotal: 2, total: 22 })
    );
  });

  it('moves a quote through its statuses', async () => {
    const response = await request(app)
      .put('/api/quotes/q1/status')
      .set(auth())
      .send({ status: 'sent' });

    expect(response.status).toBe(200);
    expect(updateQuoteStatus).toHaveBeenCalledWith('q1', 'sent');
  });

  it('rejects a status that is not one of the known ones', async () => {
    const response = await request(app)
      .put('/api/quotes/q1/status')
      .set(auth())
      .send({ status: 'maybe' });

    expect(response.status).toBe(400);
    expect(updateQuoteStatus).not.toHaveBeenCalled();
  });

  it('404s on a status change to a quote that does not exist', async () => {
    updateQuoteStatus.mockResolvedValue(null);

    expect(
      (await request(app).put('/api/quotes/nope/status').set(auth()).send({ status: 'sent' })).status
    ).toBe(404);
  });

  it('returns one', async () => {
    expect((await request(app).get('/api/quotes/q1').set(auth())).body.data.id).toBe('q1');
  });

  it('404s for a quote that does not exist', async () => {
    getQuoteById.mockResolvedValue(null);

    expect((await request(app).get('/api/quotes/nope').set(auth())).status).toBe(404);
  });

  it('updates one', async () => {
    await request(app).put('/api/quotes/q1').set(auth()).send({ notes: 'revised' });

    expect(updateQuote).toHaveBeenCalledWith('q1', expect.objectContaining({ notes: 'revised' }));
  });

  it('keeps the frozen totals when an update sends none of the lines, whatever totals it claims', async () => {
    await request(app).put('/api/quotes/q1').set(auth()).send({ notes: 'revised', total: 1, subtotal: 1, taxTotal: 1 });

    const sent = updateQuote.mock.calls[0][1];
    expect(sent).not.toHaveProperty('total');
    expect(sent).not.toHaveProperty('subtotal');
    expect(sent).not.toHaveProperty('taxTotal');
  });

  it('reprices on the server when an update replaces the lines', async () => {
    await request(app)
      .put('/api/quotes/q1')
      .set(auth())
      .send({ items: [{ serviceId: 's1', quantity: 2, unitPrice: 1 }], total: 1 });

    expect(updateQuote).toHaveBeenCalledWith('q1', expect.objectContaining(PRICED_80));
  });

  it('404s when updating one that does not exist', async () => {
    updateQuote.mockResolvedValue(null);

    expect((await request(app).put('/api/quotes/nope').set(auth()).send({ notes: 'x' })).status).toBe(
      404
    );
  });

  it('refuses an update that empties the quote', async () => {
    // A quote with no lines has nothing to price and nothing to accept, and
    // that is as true on an edit as it is on creation.
    const response = await request(app).put('/api/quotes/q1').set(auth()).send({ items: [] });

    expect(response.status).toBe(400);
    expect(updateQuote).not.toHaveBeenCalled();
  });

  it('deletes one', async () => {
    expect((await request(app).delete('/api/quotes/q1').set(auth())).status).toBe(200);
  });

  it('404s when deleting one that does not exist', async () => {
    deleteQuote.mockResolvedValue(false);

    expect((await request(app).delete('/api/quotes/nope').set(auth())).status).toBe(404);
  });

  it('needs services.delete to remove one, not merely write', async () => {
    getUserByEmail.mockResolvedValue(actor({ services: { read: true, write: true, delete: false } }));

    expect((await request(app).delete('/api/quotes/q1').set(auth())).status).toBe(403);
    expect(deleteQuote).not.toHaveBeenCalled();
  });

  it('needs the services permission, since a quote is priced service work', async () => {
    getUserByEmail.mockResolvedValue(actor({ services: { read: false } }));

    expect((await request(app).get('/api/quotes').set(auth())).status).toBe(403);
  });
});
