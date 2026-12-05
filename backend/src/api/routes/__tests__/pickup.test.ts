import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * /api/pickup through the real app with an in-memory adapter: lookups (a code can match several
 * orders), the allowed status moves, the unpaid hand-over rule and tender at the register.
 */
const getUserByEmail = vi.fn();
const getSettings = vi.fn();
const createAuditLog = vi.fn();
const getRegisters = vi.fn();
const getOpenDrawerSession = vi.fn();
const getOpenShiftForRegister = vi.fn();
const getOrderById = vi.fn();
const findPickupOrderIds = vi.fn();
const transitionFulfillment = vi.fn();
const payPickupOrder = vi.fn();
const getMessageTemplates = vi.fn();
const createMessageLog = vi.fn();
const createPaymentAttempt = vi.fn();
const updatePaymentAttempt = vi.fn();
const getPaymentAttemptById = vi.fn();
const getPaymentAttemptByChargeId = vi.fn();
const createTerminalTransaction = vi.fn();
const updateTerminalTransactionByChargeId = vi.fn();
const findOpenPickupAttempt = vi.fn();
const createCharge = vi.fn();
const getChargeStatus = vi.fn();
const getTenderType = vi.fn();
vi.mock('../../../services/terminalGateway', () => ({
  resolveTerminal: async () => ({ terminal: { createCharge, getChargeStatus }, provider: 'stripe' }),
}));

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail, getSettings, createAuditLog, getRegisters, getOpenDrawerSession, getOpenShiftForRegister,
      getOrderById, findPickupOrderIds, transitionFulfillment, payPickupOrder, getMessageTemplates, createMessageLog,
      createPaymentAttempt, updatePaymentAttempt, getPaymentAttemptById, getPaymentAttemptByChargeId, findOpenPickupAttempt,
      createTerminalTransaction, updateTerminalTransactionByChargeId, getTenderType,
    }),
  },
}));
const sendEmail = vi.fn();
vi.mock('../../../services/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/email')>()),
  sendEmail: (...a: unknown[]) => sendEmail(...a),
}));

const { default: config } = await import('../../../config');
const { DEFAULT_ORG_ID } = await import('../../middleware/auth');
const { default: app } = await import('../../../app');

const REGISTER = { id: 'reg-1', orgId: DEFAULT_ORG_ID, displayCode: 'MAIN-01', registerNumber: 1, acceptsCash: true, status: 'active' };
const token = jwt.sign({ id: 'u1', email: 'a@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' });
const auth = { Authorization: `Bearer ${token}` };
const actor = (systemRole: string, permissions: Record<string, unknown> = {}) => ({
  id: 'u1', email: 'a@example.com', status: 'active', orgId: DEFAULT_ORG_ID, roleIds: ['r1'], roles: [{ id: 'r1', name: 'Role', systemRole, permissions }],
});

let orders: Record<string, Record<string, unknown>>;
const order = (id: string, extra: Record<string, unknown> = {}) => ({
  id, fulfillmentStatus: 'READY', paid: true, total: 11, pickupCode: 'ABC234', customerName: 'Ada',
  customerEmail: 'ada@example.com', customerPhone: '5550102000', externalId: 'A-1', ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  orders = { o1: order('o1') };
  getUserByEmail.mockResolvedValue(actor('admin'));
  getSettings.mockResolvedValue({ features: { pickup: true } });
  createAuditLog.mockResolvedValue({});
  getRegisters.mockResolvedValue([REGISTER]);
  getOpenDrawerSession.mockResolvedValue({ id: 'drawer-1' });
  getOpenShiftForRegister.mockResolvedValue(null);
  getMessageTemplates.mockResolvedValue([]);
  createMessageLog.mockResolvedValue(undefined);
  sendEmail.mockResolvedValue({ status: 'sent' });
  getOrderById.mockImplementation(async (id: string) => orders[id] ?? null);
  findPickupOrderIds.mockResolvedValue([]);
  transitionFulfillment.mockImplementation(async (id: string, _from: string, to: string) => {
    orders[id] = { ...orders[id], fulfillmentStatus: to };
  });
  payPickupOrder.mockImplementation(async (id: string) => {
    orders[id] = { ...orders[id], paid: true };
  });
});

describe('GET /api/pickup/orders', () => {
  it('is 404 while the pickup switch is off', async () => {
    getSettings.mockResolvedValue({ features: {} });
    expect((await request(app).get('/api/pickup/orders').set(auth)).status).toBe(404);
  });

  it('lists READY, AWAITING_PICKUP and PICKED_UP by default', async () => {
    findPickupOrderIds.mockResolvedValue(['o1']);
    const res = await request(app).get('/api/pickup/orders').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(findPickupOrderIds).toHaveBeenCalledWith(['READY', 'AWAITING_PICKUP', 'PICKED_UP'], null, 50);
  });

  it('searches every open order and returns all matches for a shared code, never just the first', async () => {
    orders.o2 = order('o2', { customerName: 'Bob' });
    findPickupOrderIds.mockResolvedValue(['o1', 'o2']);
    const res = await request(app).get('/api/pickup/orders').query({ q: 'abc234' }).set(auth);
    expect(res.body.data.map((o: { id: string }) => o.id)).toEqual(['o1', 'o2']);
    const [statuses, search] = findPickupOrderIds.mock.calls[0];
    expect(statuses).toEqual(['SUBMITTED', 'CONFIRMED', 'READY', 'AWAITING_PICKUP', 'PICKED_UP']);
    expect(search).toEqual({ code: 'ABC234', namePattern: '%abc234%', phonePattern: null });
  });

  it('matches a phone on its digits and escapes LIKE wildcards in a name', async () => {
    await request(app).get('/api/pickup/orders').query({ q: '(555) 010' }).set(auth);
    expect(findPickupOrderIds.mock.calls[0][1].phonePattern).toBe('%555010%');
    await request(app).get('/api/pickup/orders').query({ q: '50%_' }).set(auth);
    expect(findPickupOrderIds.mock.calls[1][1].namePattern).toBe('%50\\%\\_%');
  });

  it('honours a status filter and drops unknown states', async () => {
    await request(app).get('/api/pickup/orders').query({ status: 'SUBMITTED,bogus' }).set(auth);
    expect(findPickupOrderIds.mock.calls[0][0]).toEqual(['SUBMITTED']);
  });

  it('refuses a caller without orders.read', async () => {
    getUserByEmail.mockResolvedValue(actor('custom', {}));
    expect((await request(app).get('/api/pickup/orders').set(auth)).status).toBe(403);
  });
});

describe('POST /api/pickup/orders/:id/status', () => {
  const move = (id: string, status: string) => request(app).post(`/api/pickup/orders/${id}/status`).set(auth).send({ status });

  it('moves READY to AWAITING_PICKUP, audits it and does not message the customer', async () => {
    const res = await move('o1', 'AWAITING_PICKUP');
    expect(res.status).toBe(200);
    expect(transitionFulfillment).toHaveBeenCalledWith('o1', 'READY', 'AWAITING_PICKUP');
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'update', entity: 'order' }));
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('sends the pickup_ready message when an order becomes READY', async () => {
    orders.o1 = order('o1', { fulfillmentStatus: 'CONFIRMED' });
    const res = await move('o1', 'READY');
    expect(res.status).toBe(200);
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'ada@example.com', template: 'pickup_ready' }));
  });

  it('still succeeds when the customer message fails', async () => {
    orders.o1 = order('o1', { fulfillmentStatus: 'SUBMITTED' });
    sendEmail.mockRejectedValue(new Error('smtp down'));
    expect((await move('o1', 'READY')).status).toBe(200);
  });

  it('refuses moves the table does not allow', async () => {
    orders.o1 = order('o1', { fulfillmentStatus: 'SUBMITTED' });
    expect((await move('o1', 'PICKED_UP')).status).toBe(409);
    orders.o1 = order('o1', { fulfillmentStatus: 'COMPLETED' });
    expect((await move('o1', 'READY')).status).toBe(409);
    orders.o1 = order('o1', { fulfillmentStatus: 'READY' });
    expect((await move('o1', 'READY')).status).toBe(409);
    expect(transitionFulfillment).not.toHaveBeenCalled();
  });

  it('refuses CANCELED and unknown states at validation', async () => {
    expect((await move('o1', 'CANCELED')).status).toBe(400);
    expect((await move('o1', 'nope')).status).toBe(400);
  });

  it('will not hand over an unpaid order', async () => {
    orders.o1 = order('o1', { paid: false });
    const res = await move('o1', 'PICKED_UP');
    expect(res.status).toBe(409);
    expect(res.body.code ?? res.body.error?.code).toBe('PAYMENT_REQUIRED');
    expect(transitionFulfillment).not.toHaveBeenCalled();
  });

  it('hands over a paid order and then completes it', async () => {
    expect((await move('o1', 'PICKED_UP')).status).toBe(200);
    expect((await move('o1', 'COMPLETED')).status).toBe(200);
    expect(transitionFulfillment.mock.calls.map((c) => c.slice(1))).toEqual([['READY', 'PICKED_UP'], ['PICKED_UP', 'COMPLETED']]);
  });

  it('is 404 for an in-store sale or a missing order', async () => {
    orders.o1 = order('o1', { fulfillmentStatus: null });
    expect((await move('o1', 'READY')).status).toBe(404);
    expect((await move('zzz', 'READY')).status).toBe(404);
  });

  it('refuses a caller without orders.write', async () => {
    getUserByEmail.mockResolvedValue(actor('custom', { orders: { read: true } }));
    expect((await move('o1', 'AWAITING_PICKUP')).status).toBe(403);
  });
});

describe('POST /api/pickup/orders/:id/pay', () => {
  const pay = (body: unknown, id = 'o1') => request(app).post(`/api/pickup/orders/${id}/pay`).set(auth).send(body as object);

  beforeEach(() => {
    orders.o1 = order('o1', { paid: false, total: 11 });
  });

  it('takes cash against the stored total, with change and the open drawer', async () => {
    const res = await pay({ payments: [{ method: 'cash', amount: 11 }], cashTendered: 20 });
    expect(res.status).toBe(200);
    expect(payPickupOrder).toHaveBeenCalledWith('o1', expect.objectContaining({
      payments: [{ method: 'cash', amount: 11 }], paymentMethod: 'Cash', amountTendered: 20, changeGiven: 9,
      registerId: 'reg-1', drawerSessionId: 'drawer-1', cashierUserId: 'u1',
    }));
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'update', entity: 'order' }));
  });

  it('refuses a tender that does not add up to the order total', async () => {
    expect((await pay({ payments: [{ method: 'cash', amount: 5 }] })).status).toBe(400);
    expect(payPickupOrder).not.toHaveBeenCalled();
  });

  it('refuses a card tender and any price field', async () => {
    expect((await pay({ payments: [{ method: 'card', amount: 11 }] })).status).toBe(400);
    expect((await pay({ payments: [{ method: 'cash', amount: 11 }], total: 1 })).status).toBe(400);
  });

  it('refuses an order that is already paid', async () => {
    orders.o1 = order('o1', { paid: true });
    expect((await pay({ payments: [{ method: 'cash', amount: 11 }] })).status).toBe(409);
  });

  it('refuses cash at a card-only register', async () => {
    getRegisters.mockResolvedValue([{ ...REGISTER, acceptsCash: false }]);
    expect((await pay({ payments: [{ method: 'cash', amount: 11 }] })).status).toBe(422);
  });

  it('records a non-cash tender with no drawer lookup', async () => {
    const res = await pay({ payments: [{ method: 'zelle', amount: 11, reference: 'z-1' }] });
    expect(res.status).toBe(200);
    expect(getOpenDrawerSession).not.toHaveBeenCalled();
    expect(payPickupOrder.mock.calls[0][1].drawerSessionId).toBeNull();
  });

  describe('a shop-defined payment type', () => {
    const TYPE = '22222222-2222-4222-8222-222222222222';
    const venmo = { id: TYPE, name: 'Venmo', enabled: true, sortOrder: 1, referenceMode: 'optional', referenceLabel: 'Handle' };
    const custom = (extra: Record<string, unknown> = {}) => ({ payments: [{ method: 'custom', amount: 11, tenderTypeId: TYPE, ...extra }] });
    beforeEach(() => getTenderType.mockResolvedValue(venmo));

    it('records the type, its name and the trimmed reference, and labels the sale by the type', async () => {
      const res = await pay(custom({ reference: ' @shop ' }));
      expect(res.status).toBe(200);
      expect(payPickupOrder).toHaveBeenCalledWith('o1', expect.objectContaining({
        paymentMethod: 'Venmo',
        payments: [{ method: 'custom', amount: 11, reference: '@shop', tenderTypeId: TYPE, tenderName: 'Venmo' }],
      }));
      expect(getOpenDrawerSession).not.toHaveBeenCalled();
    });

    it('refuses a blank reference the type requires', async () => {
      getTenderType.mockResolvedValue({ ...venmo, referenceMode: 'required', referenceLabel: 'Check #' });
      expect((await pay(custom())).status).toBe(400);
      expect(payPickupOrder).not.toHaveBeenCalled();
    });

    it('refuses an unknown, other-org or disabled type, and a custom payment with no type', async () => {
      getTenderType.mockResolvedValueOnce(null);
      expect((await pay(custom())).status).toBe(400);
      getTenderType.mockResolvedValueOnce({ ...venmo, enabled: false });
      expect((await pay(custom())).status).toBe(400);
      expect((await pay({ payments: [{ method: 'custom', amount: 11 }] })).status).toBe(400);
      expect(payPickupOrder).not.toHaveBeenCalled();
    });
  });

  it('lets a paid order be handed over afterwards', async () => {
    await pay({ payments: [{ method: 'cash', amount: 11 }] });
    const res = await request(app).post('/api/pickup/orders/o1/status').set(auth).send({ status: 'PICKED_UP' });
    expect(res.status).toBe(200);
  });
});

describe('card at pickup', () => {
  const ATT = '11111111-1111-4111-8111-111111111111';
  const attempt = (extra: Record<string, unknown> = {}) => ({
    id: ATT, status: 'authorized', chargeId: 'ch_1', amountCents: 1100, orderId: null, failureReason: null,
    cartSnapshot: { pickupOrderId: 'o1' }, ...extra,
  });
  const pay = () => request(app).post('/api/pickup/orders/o1/pay').set(auth).send({ payments: [{ method: 'card', amount: 11 }], attemptId: ATT });

  beforeEach(() => {
    orders.o1 = order('o1', { paid: false, total: 11 });
    findOpenPickupAttempt.mockResolvedValue(null);
    updatePaymentAttempt.mockResolvedValue({});
    updateTerminalTransactionByChargeId.mockResolvedValue(undefined);
  });

  it('starts a charge for the stored total', async () => {
    createPaymentAttempt.mockResolvedValue({ id: ATT });
    createCharge.mockResolvedValue({ chargeId: 'ch_1', status: 'pending' });
    const res = await request(app).post('/api/pickup/orders/o1/card-charge').set(auth).send({});
    expect(res.status).toBe(202);
    expect(createCharge).toHaveBeenCalledWith(1100, 'USD', expect.objectContaining({ idempotencyKey: ATT }));
    expect(createPaymentAttempt).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 1100, cartSnapshot: { pickupOrderId: 'o1' } }));
    expect(payPickupOrder).not.toHaveBeenCalled();
  });

  const charge = () => request(app).post('/api/pickup/orders/o1/card-charge').set(auth).send({});

  it('backs out of a charge when a cancel claimed the order meanwhile', async () => {
    createPaymentAttempt.mockResolvedValue({ id: ATT });
    getOrderById
      .mockResolvedValueOnce(orders.o1)
      .mockResolvedValueOnce({ ...orders.o1, cancelClaimedAt: Date.now() });
    const res = await charge();
    expect(res.status).toBe(409);
    expect(createCharge).not.toHaveBeenCalled();
    expect(updatePaymentAttempt).toHaveBeenCalledWith(ATT, expect.objectContaining({ status: 'failed' }));
  });

  it('does not charge again while an attempt is pending', async () => {
    findOpenPickupAttempt.mockResolvedValue(attempt({ status: 'pending' }));
    const res = await charge();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CARD_PENDING');
    expect(res.body.data.attemptId).toBe(ATT);
    expect(createCharge).not.toHaveBeenCalled();
    expect(createPaymentAttempt).not.toHaveBeenCalled();
  });

  it('hands back the authorized attempt instead of charging again', async () => {
    findOpenPickupAttempt.mockResolvedValue(attempt());
    const res = await charge();
    expect(res.status).toBe(202);
    expect(res.body.data.attemptId).toBe(ATT);
    expect(createCharge).not.toHaveBeenCalled();
  });

  it('allows a new charge after a decline', async () => {
    createPaymentAttempt.mockResolvedValue({ id: ATT });
    findOpenPickupAttempt.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: ATT, status: 'pending' });
    createCharge.mockResolvedValue({ chargeId: 'ch_2', status: 'pending' });
    expect((await charge()).status).toBe(202);
    expect(createCharge).toHaveBeenCalledTimes(1);
  });

  it('loses a concurrent race to the earlier attempt without charging', async () => {
    createPaymentAttempt.mockResolvedValue({ id: 'mine' });
    findOpenPickupAttempt.mockResolvedValueOnce(null).mockResolvedValueOnce(attempt({ status: 'pending' }));
    expect((await charge()).status).toBe(409);
    expect(createCharge).not.toHaveBeenCalled();
    expect(updatePaymentAttempt).toHaveBeenCalledWith('mine', expect.objectContaining({ status: 'failed' }));
  });

  it('marks paid on an approved charge and links the attempt', async () => {
    getPaymentAttemptById.mockResolvedValue(attempt());
    const res = await pay();
    expect(res.status).toBe(200);
    expect(payPickupOrder).toHaveBeenCalledWith('o1', expect.objectContaining({ payments: [{ method: 'card', amount: 11, reference: 'ch_1' }] }));
    expect(updatePaymentAttempt).toHaveBeenCalledWith(ATT, { status: 'completed', orderId: 'o1' });
  });

  it('still answers paid when linking the attempt afterwards fails', async () => {
    getPaymentAttemptById.mockResolvedValue(attempt());
    updatePaymentAttempt.mockRejectedValueOnce(new Error('db down'));
    expect((await pay()).status).toBe(200);
    expect(payPickupOrder).toHaveBeenCalled();
  });

  it('refuses card and payment on a register that is not active', async () => {
    getRegisters.mockResolvedValue([{ ...REGISTER, status: 'suspended' }]);
    expect((await charge()).status).toBe(409);
    expect((await pay()).status).toBe(409);
    expect(createCharge).not.toHaveBeenCalled();
  });

  it('refuses card and payment until a cashier signs in where the register requires it', async () => {
    getRegisters.mockResolvedValue([{ ...REGISTER, requireSignIn: true }]);
    expect((await charge()).status).toBe(409);
    expect((await pay()).status).toBe(409);
    expect(createCharge).not.toHaveBeenCalled();
  });

  it('takes no payment on a cancelled order', async () => {
    orders.o1 = order('o1', { paid: false, fulfillmentStatus: 'CANCELED' });
    expect((await pay()).status).toBe(409);
    expect((await charge()).status).toBe(409);
    expect(createCharge).not.toHaveBeenCalled();
    expect(payPickupOrder).not.toHaveBeenCalled();
  });

  it('reports a settings failure on the card terminal check as an error', async () => {
    getSettings.mockResolvedValueOnce({ features: { pickup: true } }).mockRejectedValueOnce(new Error('db down'));
    expect((await request(app).get('/api/pickup/card-terminal').set(auth)).status).toBe(500);
  });

  it('fails the attempt when the reader cannot start the charge', async () => {
    createPaymentAttempt.mockResolvedValue({ id: ATT });
    createCharge.mockRejectedValue(new Error('reader offline'));
    expect((await charge()).status).toBeGreaterThanOrEqual(400);
    expect(updatePaymentAttempt).toHaveBeenCalledWith(ATT, expect.objectContaining({ status: 'failed', failureReason: 'reader offline' }));
  });

  it('refuses an approved charge whose amount is not the order total', async () => {
    getPaymentAttemptById.mockResolvedValue(attempt({ amountCents: 900 }));
    expect((await pay()).status).toBe(422);
    expect(payPickupOrder).not.toHaveBeenCalled();
  });

  it('settles a pending attempt from the processor through recordChargeOutcome', async () => {
    getPaymentAttemptById.mockResolvedValueOnce(attempt({ status: 'pending' })).mockResolvedValue(attempt());
    getPaymentAttemptByChargeId.mockResolvedValue({ id: ATT, status: 'pending' });
    getChargeStatus.mockResolvedValue({ chargeId: 'ch_1', status: 'approved' });
    expect((await pay()).status).toBe(200);
    expect(updatePaymentAttempt).toHaveBeenCalledWith(ATT, { status: 'authorized' });
  });

  it('leaves the order unpaid while pending', async () => {
    getPaymentAttemptById.mockResolvedValue(attempt({ status: 'pending' }));
    getPaymentAttemptByChargeId.mockResolvedValue({ id: ATT, status: 'pending' });
    getChargeStatus.mockResolvedValue({ chargeId: 'ch_1', status: 'pending' });
    const res = await pay();
    expect(res.status).toBe(409);
    expect(res.body.code ?? res.body.error?.code).toBe('CARD_PENDING');
    expect(payPickupOrder).not.toHaveBeenCalled();
  });

  it('leaves the order unpaid on a decline', async () => {
    getPaymentAttemptById.mockResolvedValue(attempt({ status: 'failed', failureReason: 'insufficient_funds' }));
    expect((await pay()).status).toBe(409);
    expect(payPickupOrder).not.toHaveBeenCalled();
  });

  it('refuses an attempt already recorded, one for another order, and a replay once paid', async () => {
    getPaymentAttemptById.mockResolvedValue(attempt({ orderId: 'o9' }));
    expect((await pay()).status).toBe(409);
    getPaymentAttemptById.mockResolvedValue(attempt({ cartSnapshot: { pickupOrderId: 'other' } }));
    expect((await pay()).status).toBe(404);
    orders.o1 = order('o1', { paid: true });
    getPaymentAttemptById.mockResolvedValue(attempt());
    expect((await pay()).status).toBe(409);
    expect(payPickupOrder).not.toHaveBeenCalled();
  });

  it('reports whether a terminal is available', async () => {
    expect((await request(app).get('/api/pickup/card-terminal').set(auth)).body.data.available).toBe(false);
    getRegisters.mockResolvedValue([{ ...REGISTER, terminalProvider: 'stripe' }]);
    expect((await request(app).get('/api/pickup/card-terminal').set(auth)).body.data.available).toBe(true);
  });
});
