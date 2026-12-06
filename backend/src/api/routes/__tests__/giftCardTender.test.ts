import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * Gift cards at the register: paying with one, selling one, the card terminal, refunds, the admin
 * routes, and the lockout that guards every place a code is typed. The ledger itself (locking,
 * rollback, no overdraw) is exercised against real databases in the adapter suites; here the
 * adapter is a mock, so these pin the wiring around it.
 */
const getUserByEmail = vi.fn();
const getProductById = vi.fn();
const getSettings = vi.fn();
const createOrder = vi.fn();
const createAuditLog = vi.fn();
const getRegisterById = vi.fn();
const getRegisters = vi.fn();
const getOpenDrawerSession = vi.fn();
const getOpenShiftForRegister = vi.fn();
const getPaymentAttemptById = vi.fn();
const updatePaymentAttempt = vi.fn();
const createPaymentAttempt = vi.fn();
const createTerminalTransaction = vi.fn();
const updateTerminalTransactionByChargeId = vi.fn();
const findGiftCardByHash = vi.fn();
const createGiftCard = vi.fn();
const reloadGiftCard = vi.fn();
const voidGiftCard = vi.fn();
const getGiftCard = vi.fn();
const refundToGiftCards = vi.fn();
const listGiftCards = vi.fn();
const getGiftCardHistory = vi.fn();
const getGiftCardLiability = vi.fn();
const getMessageTemplates = vi.fn();
const createMessageLog = vi.fn();
const getReturnById = vi.fn();
const createRefundTransaction = vi.fn();
const updateReturnRefundStatus = vi.fn();
const createCharge = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail,
      getProductById,
      getSettings,
      listLocationTimezones: async () => [],
      listTaxClasses: async () => [],
      listTaxRates: async () => [],
      createOrder,
      createAuditLog,
      getRegisterById,
      getRegisters,
      getOpenDrawerSession,
      getOpenShiftForRegister,
      getPaymentAttemptById,
      updatePaymentAttempt,
      createPaymentAttempt,
      createTerminalTransaction,
      updateTerminalTransactionByChargeId,
      findGiftCardByHash,
      createGiftCard,
      reloadGiftCard,
      voidGiftCard,
      getGiftCard,
      refundToGiftCards,
      listGiftCards,
      getGiftCardHistory,
      getGiftCardLiability,
      getMessageTemplates,
      createMessageLog,
      getReturnById,
      createRefundTransaction,
      updateReturnRefundStatus,
      getMembershipCreditRefundRoom: () => Promise.resolve(null),
      restoreMembershipBenefitsForReturn: () => Promise.resolve({ restoredUnits: 0, creditCents: 0 }),
      getOrderById: () => Promise.resolve({ id: 'o1', total: 12.5, cardTransactionId: null }),
    }),
  },
}));

vi.mock('../../../terminal/TerminalAdapterFactory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../terminal/TerminalAdapterFactory')>();
  return { ...actual, createTerminalAdapter: () => ({ createCharge }) };
});

const { default: config } = await import('../../../config');
const { DEFAULT_ORG_ID } = await import('../../middleware/auth');
const { default: app } = await import('../../../app');
const giftCards = await import('../../../services/giftCards');
const { resetGiftCardLockouts } = await import('../../../services/giftCardLockout');

const TEA = { id: 'p-tea', name: 'Tea', basePrice: 5, variants: [{ id: 'v1', stock: 100, enabled: true }] };
/** $20.00. */
const CART = { items: [{ productId: 'p-tea', variantId: 'v1', quantity: 4 }] };
const REGISTER = {
  id: 'reg-1',
  orgId: DEFAULT_ORG_ID,
  displayCode: 'MAIN-01',
  registerNumber: 1,
  hasCashDrawer: true,
  acceptsCash: true,
  canRefund: true,
  status: 'active',
};

const CODE = giftCards.generateCode();
const CARD = { id: 'card-1', last4: CODE.slice(-4), status: 'active', expiresAt: null, balanceCents: 1200, createdAt: 1 };

const token = () => jwt.sign({ id: 'u1', email: 'a@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' });
const auth = () => ({ Authorization: `Bearer ${token()}` });
const actor = (systemRole: string, permissions: Record<string, unknown> = {}) => ({
  id: 'u1',
  email: 'a@example.com',
  status: 'active',
  orgId: '00000000-0000-0000-0000-000000000001',
  roleIds: ['r1'],
  roles: [{ id: 'r1', name: 'Role', systemRole, permissions }],
});

const pay = (body: Record<string, unknown>) => request(app).post('/api/orders').set(auth()).send(body);
const stored = () => createOrder.mock.calls[0][0];

beforeEach(() => {
  vi.clearAllMocks();
  resetGiftCardLockouts();
  getMessageTemplates.mockResolvedValue([]);
  createMessageLog.mockResolvedValue(undefined);
  getUserByEmail.mockResolvedValue(actor('admin'));
  getProductById.mockResolvedValue(TEA);
  getSettings.mockResolvedValue({ taxRateDefault: 0, features: { giftCards: true }, config: {} });
  createAuditLog.mockResolvedValue({});
  getRegisters.mockResolvedValue([REGISTER]);
  getRegisterById.mockResolvedValue(REGISTER);
  getOpenDrawerSession.mockResolvedValue(null);
  getOpenShiftForRegister.mockResolvedValue(null);
  updatePaymentAttempt.mockResolvedValue({});
  createPaymentAttempt.mockImplementation(async (data) => ({ id: 'att-1', ...data }));
  createTerminalTransaction.mockResolvedValue({ id: 't1' });
  updateTerminalTransactionByChargeId.mockResolvedValue(undefined);
  createCharge.mockResolvedValue({ chargeId: 'ch_1', status: 'pending' });
  findGiftCardByHash.mockImplementation(async (hash: string) => (hash === giftCards.hashCode(CODE) ? CARD : null));
  createOrder.mockImplementation(async (order: Record<string, unknown>) => ({
    id: 'o1',
    ...order,
    giftCardsIssued: ((order.giftCardsToIssue as Array<Record<string, unknown>>) ?? []).map((sale, i) => ({
      id: `sold-${i}`,
      last4: sale.last4,
      amountCents: sale.amountCents,
      expiresAt: sale.expiresAt,
    })),
  }));
});

describe('paying with a gift card', () => {
  it('redeems part of the card and sends the rest to another tender, carrying the card id and never the code', async () => {
    const response = await pay({
      ...CART,
      paymentMethod: 'Split',
      payments: [
        { method: 'gift_card', amount: 12, reference: CODE },
        { method: 'cash', amount: 8 },
      ],
    });

    expect(response.status).toBe(201);
    expect(stored().payments).toEqual([
      { method: 'gift_card', amount: 12, reference: 'card-1' },
      { method: 'cash', amount: 8 },
    ]);
    expect(stored().paymentMethod).toBe('Split');
    expect(stored().giftCardActorId).toBe('u1');
    expect(JSON.stringify([createOrder.mock.calls, createAuditLog.mock.calls, response.body])).not.toContain(CODE);
  });

  it('accepts a code typed in groups and lower case', async () => {
    const typed = giftCards.formatCode(CODE).toLowerCase();
    const response = await pay({ ...CART, paymentMethod: 'Split', payments: [{ method: 'gift_card', amount: 20, reference: typed }] });
    expect(response.status).toBe(201);
    expect(stored().payments[0].reference).toBe('card-1');
  });

  it('settles a card portion against a terminal charge for the remainder only', async () => {
    getPaymentAttemptById.mockResolvedValue({ id: 'att-1', amountCents: 800, orderId: null });
    const attemptId = '11111111-1111-4111-8111-111111111111';
    const ok = await pay({
      ...CART,
      attemptId,
      paymentMethod: 'Split',
      payments: [
        { method: 'gift_card', amount: 12, reference: CODE },
        { method: 'card', amount: 8 },
      ],
    });
    expect(ok.status).toBe(201);

    createOrder.mockClear();
    // A card portion that disagrees with what the reader was charged is refused before anything is written.
    const wrong = await pay({
      ...CART,
      attemptId,
      paymentMethod: 'Split',
      payments: [
        { method: 'gift_card', amount: 4, reference: CODE },
        { method: 'card', amount: 16 },
      ],
    });
    expect(wrong.status).toBe(422);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('turns a failed redemption inside the order transaction into a 4xx, with no other effect here', async () => {
    const { ValidationError } = await import('../../../utils/errors');
    createOrder.mockRejectedValue(new ValidationError('The gift card balance does not cover that amount'));
    const response = await pay({ ...CART, paymentMethod: 'Gift Card', payments: [{ method: 'gift_card', amount: 20, reference: CODE }] });
    expect(response.status).toBe(400);
    expect(response.body.error ?? response.body.message).toMatch(/does not cover/);
  });

  it('refuses a gift card payment with no code, including as a single tender', async () => {
    expect((await pay({ ...CART, paymentMethod: 'gift_card' })).status).toBe(400);
    expect((await pay({ ...CART, paymentMethod: 'x', payments: [{ method: 'gift_card', amount: 20 }] })).status).toBe(400);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('is refused when gift cards are off', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 0, features: {}, config: {} });
    const response = await pay({ ...CART, paymentMethod: 'x', payments: [{ method: 'gift_card', amount: 20, reference: CODE }] });
    expect(response.status).toBe(403);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('locks the caller after five bad codes, and then refuses even the right one', async () => {
    const typo = CODE.slice(0, 15) + (CODE[15] === 'A' ? 'B' : 'A');
    for (let i = 0; i < 5; i++) {
      const bad = await pay({ ...CART, paymentMethod: 'x', payments: [{ method: 'gift_card', amount: 20, reference: i % 2 ? typo : 'ZZZZZZZZZZZZZZZZ' }] });
      expect([400, 404]).toContain(bad.status);
    }
    const locked = await pay({ ...CART, paymentMethod: 'x', payments: [{ method: 'gift_card', amount: 20, reference: CODE }] });
    expect(locked.status).toBe(429);
    expect(locked.body.error ?? locked.body.message).toMatch(/Too many incorrect gift card codes/);
    expect(createOrder).not.toHaveBeenCalled();
  });
});

describe('selling a gift card', () => {
  const sale = { items: [{ productId: 'p-tea', variantId: 'v1', quantity: 1 }], giftCards: [{ amountCents: 5000 }] };

  it('prices the card untaxed and undiscounted, returns the code once, and never stores or audits it', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 10, features: { giftCards: true }, config: {} });
    const response = await pay({
      ...sale,
      appliedDiscounts: [{ source: 'manual', type: 'percentage', value: 100, reason: 'test' }],
      paymentMethod: 'Cash',
    });

    expect(response.status).toBe(201);
    const order = stored();
    expect(order.giftCardSoldCents).toBe(5000);
    expect(order.taxTotal).toBe(0); // the tea is discounted away entirely, and the card is not taxable
    expect(order.discountTotal).toBe(5); // never reaches the $50 card
    expect(order.total).toBe(50);
    expect(order.payments).toEqual([{ method: 'cash', amount: 50 }]);
    expect(order.giftCardsToIssue).toHaveLength(1);

    const [issued] = response.body.data.giftCardsIssued;
    expect(giftCards.isValidCode(issued.code)).toBe(true);
    expect(issued).toMatchObject({ amountCents: 5000, last4: giftCards.normalizeCode(issued.code).slice(-4) });
    expect(order.giftCardsToIssue[0].codeHash).toBe(giftCards.hashCode(issued.code));
    const everythingElse = JSON.stringify([createOrder.mock.calls, createAuditLog.mock.calls]);
    expect(everythingElse).not.toContain(giftCards.normalizeCode(issued.code));
    expect(everythingElse).not.toContain(issued.code);
  });

  it('sells a card on its own, taxing nothing', async () => {
    getSettings.mockResolvedValue({ taxRateDefault: 10, features: { giftCards: true }, config: {} });
    const response = await pay({ giftCards: [{ amountCents: 2500 }], paymentMethod: 'Cash' });
    expect(response.status).toBe(201);
    expect(stored().total).toBe(25);
    expect(stored().taxTotal).toBe(0);
  });

  it('refuses paying for a gift card with a gift card', async () => {
    const response = await pay({
      ...sale,
      paymentMethod: 'x',
      payments: [{ method: 'gift_card', amount: 55, reference: CODE }],
    });
    expect(response.status).toBe(400);
    expect(response.body.error ?? response.body.message).toMatch(/cannot be used to buy a gift card/);
    expect(createOrder).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, giftCards.GIFT_CARD_MAX_CENTS + 1])('refuses an amount of %s cents', async (amountCents) => {
    expect((await pay({ giftCards: [{ amountCents }], paymentMethod: 'Cash' })).status).toBe(400);
  });

  it('refuses an empty cart and a sale when gift cards are off', async () => {
    expect((await pay({ paymentMethod: 'Cash' })).status).toBe(400);
    getSettings.mockResolvedValue({ taxRateDefault: 0, features: {}, config: {} });
    expect((await pay({ ...sale, paymentMethod: 'Cash' })).status).toBe(403);
  });

  it('can be quoted', async () => {
    const response = await request(app).post('/api/orders/quote').set(auth()).send({ giftCards: [{ amountCents: 1000 }] });
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ total: 10, taxTotal: 0, giftCardSoldCents: 1000 });
  });
});

describe('card terminal with a gift card', () => {
  const charge = (body: Record<string, unknown>) => request(app).post('/api/terminal/charge').set(auth()).send({ ...CART, ...body });

  it('charges the reader only what the gift card does not cover, and spends nothing', async () => {
    const response = await charge({ giftCardCode: CODE });

    expect(response.status).toBe(202);
    expect(createCharge).toHaveBeenCalledWith(800, expect.any(String), expect.anything());
    expect(response.body.data).toMatchObject({ amount: 800, giftCardCents: 1200 });
    // Redemption belongs to the order created afterwards; there is nothing here that could spend it.
    expect(createOrder).not.toHaveBeenCalled();
    expect(refundToGiftCards).not.toHaveBeenCalled();
    const snapshot = createPaymentAttempt.mock.calls[0][0].cartSnapshot;
    expect(snapshot.giftCard).toEqual({ id: 'card-1', last4: CARD.last4, cents: 1200 });
    expect(JSON.stringify(createPaymentAttempt.mock.calls)).not.toContain(CODE);
  });

  it('refuses a charge when the card covers the whole sale', async () => {
    findGiftCardByHash.mockResolvedValue({ ...CARD, balanceCents: 100_000 });
    const response = await charge({ giftCardCode: CODE });
    expect(response.status).toBe(400);
    expect(createCharge).not.toHaveBeenCalled();
  });

  it('refuses a gift card on a cart that sells one, and an unusable card', async () => {
    expect((await charge({ giftCardCode: CODE, giftCards: [{ amountCents: 500 }] })).status).toBe(400);
    findGiftCardByHash.mockResolvedValue({ ...CARD, status: 'void' });
    expect((await charge({ giftCardCode: CODE })).status).toBe(400);
    expect(createCharge).not.toHaveBeenCalled();
  });

  it('is under the same lockout as checkout', async () => {
    findGiftCardByHash.mockResolvedValue(null);
    for (let i = 0; i < 5; i++) expect((await charge({ giftCardCode: CODE })).status).toBe(404);
    expect((await charge({ giftCardCode: CODE })).status).toBe(429);
    expect((await pay({ ...CART, paymentMethod: 'x', payments: [{ method: 'gift_card', amount: 20, reference: CODE }] })).status).toBe(429);
  });

  it('can charge for a gift card sold in the cart', async () => {
    const response = await charge({ items: [], giftCards: [{ amountCents: 2500 }] });
    expect(response.status).toBe(202);
    expect(createCharge).toHaveBeenCalledWith(2500, expect.any(String), expect.anything());
  });
});

describe('refunding to a gift card', () => {
  const refund = (body: Record<string, unknown>) => request(app).post('/api/returns/ret-1/process-refund').set(auth()).send(body);

  beforeEach(() => {
    getReturnById.mockResolvedValue({ id: 'ret-1', originalOrderId: 'o1', status: 'approved', refundStatus: 'pending', total: 12.5 });
    createRefundTransaction.mockResolvedValue({ id: 'rt-1' });
    updateReturnRefundStatus.mockResolvedValue({});
    refundToGiftCards.mockResolvedValue([{ cardId: 'card-1', last4: 'ABCD', amountCents: 1250 }]);
  });

  it('re-credits the cards the original sale was paid with, in cents, before recording the refund', async () => {
    const response = await refund({ refundMethod: 'gift_card' });
    expect(response.status).toBe(200);
    expect(refundToGiftCards).toHaveBeenCalledWith('o1', 1250, 'u1', expect.any(Number));
    expect(createRefundTransaction).toHaveBeenCalledWith(expect.objectContaining({ paymentMethod: 'gift_card', amount: 12.5 }));
    expect(refundToGiftCards.mock.invocationCallOrder[0]).toBeLessThan(createRefundTransaction.mock.invocationCallOrder[0]);
  });

  it('leaves the return unrefunded when the cards cannot take it back', async () => {
    const { ValidationError } = await import('../../../utils/errors');
    refundToGiftCards.mockRejectedValue(new ValidationError('That is more than was paid by gift card on this sale'));
    const response = await refund({ refundMethod: 'gift_card' });
    expect(response.status).toBe(400);
    expect(createRefundTransaction).not.toHaveBeenCalled();
    expect(updateReturnRefundStatus).not.toHaveBeenCalled();
  });
});

describe('/api/gift-cards', () => {
  const post = (path: string, body: Record<string, unknown> = {}) => request(app).post(`/api/gift-cards${path}`).set(auth()).send(body);
  const ID = '22222222-2222-4222-8222-222222222222';

  it('looks a code up without ever returning the code or its hash', async () => {
    getUserByEmail.mockResolvedValue(actor('standard', { orders: { write: true } }));
    const response = await post('/lookup', { code: giftCards.formatCode(CODE) });

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ id: 'card-1', last4: CARD.last4, status: 'active', balanceCents: 1200, expiresAt: null });
    const text = JSON.stringify(response.body);
    expect(text).not.toContain(CODE);
    expect(text).not.toContain(giftCards.hashCode(CODE));
  });

  it('reports a card past its date as expired', async () => {
    findGiftCardByHash.mockResolvedValue({ ...CARD, expiresAt: 1 });
    expect((await post('/lookup', { code: CODE })).body.data.status).toBe('expired');
  });

  it('answers wrong codes with 400 and 404, then 429 once five have failed, even for the right code', async () => {
    const typo = CODE.slice(0, 15) + (CODE[15] === 'A' ? 'B' : 'A');
    // A bad check character is a 400; a well-formed code nobody holds is a 404. Both count.
    expect((await post('/lookup', { code: typo })).status).toBe(400);
    const unknown = giftCards.generateCode();
    for (let i = 0; i < 4; i++) expect((await post('/lookup', { code: unknown })).status).toBe(404);
    const locked = await post('/lookup', { code: CODE });
    expect(locked.status).toBe(429);
    expect(locked.body.error ?? locked.body.message).toMatch(/Try again in/);
  });

  it('validates the lookup body and needs sign-in and the feature', async () => {
    expect((await post('/lookup', {})).status).toBe(400);
    expect((await request(app).post('/api/gift-cards/lookup').send({ code: CODE })).status).toBe(401);
    getSettings.mockResolvedValue({ features: {}, config: {} });
    expect((await post('/lookup', { code: CODE })).status).toBe(403);
  });

  it('needs no permission a cashier lacks for lookup, but issue, reload and void need discounts.write', async () => {
    getUserByEmail.mockResolvedValue(actor('standard', { orders: { read: true, write: true } }));
    expect((await post('/lookup', { code: CODE })).status).toBe(200);
    expect((await post('', { amountCents: 1000 })).status).toBe(403);
    expect((await post(`/${ID}/reload`, { amountCents: 1000 })).status).toBe(403);
    expect((await post(`/${ID}/void`)).status).toBe(403);
    expect(createGiftCard).not.toHaveBeenCalled();

    getUserByEmail.mockResolvedValue(actor('standard', { discounts: { write: true } }));
    createGiftCard.mockResolvedValue({ id: 'new', last4: 'WXYZ', balanceCents: 1000, expiresAt: null });
    expect((await post('', { amountCents: 1000 })).status).toBe(201);
  });

  it('issues once with the code in the response, audited without it', async () => {
    createGiftCard.mockImplementation(async (input: { last4: string; amountCents: number }) => ({
      id: 'new',
      last4: input.last4,
      balanceCents: input.amountCents,
      expiresAt: null,
    }));
    const response = await post('', { amountCents: 2500 });

    expect(response.status).toBe(201);
    const { code } = response.body.data;
    expect(giftCards.isValidCode(code)).toBe(true);
    expect(createGiftCard.mock.calls[0][0].codeHash).toBe(giftCards.hashCode(code));
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'create', entity: 'gift_card', entityId: 'new' }));
    expect(JSON.stringify([createGiftCard.mock.calls, createAuditLog.mock.calls])).not.toContain(giftCards.normalizeCode(code));
    expect((await post('', { amountCents: 0 })).status).toBe(400);
    expect((await post('', { amountCents: 1.5 })).status).toBe(400);
    expect((await post('', {})).status).toBe(400);
  });

  it('reloads and voids by id, audited', async () => {
    getGiftCard.mockResolvedValue(CARD);
    reloadGiftCard.mockResolvedValue({ ...CARD, balanceCents: 2200 });
    voidGiftCard.mockResolvedValue({ ...CARD, status: 'void', balanceCents: 0 });

    expect((await post(`/${ID}/reload`, { amountCents: 1000 })).body.data.balanceCents).toBe(2200);
    expect((await post(`/${ID}/void`)).body.data.status).toBe('void');
    expect(createAuditLog).toHaveBeenCalledTimes(2);
    expect((await post('/not-an-id/reload', { amountCents: 1000 })).status).toBe(400);
    expect((await post('/not-an-id/void')).status).toBe(400);
  });

  it('rate limits lookups, hits and misses alike', async () => {
    let last = 0;
    for (let i = 0; i < config.rateLimit.maxGiftCardLookups + 1; i++) last = (await post('/lookup', { code: CODE })).status;
    expect(last).toBe(429);
  });
});

describe('gift card admin reads, report and email', () => {
  const get = (path: string) => request(app).get(path).set(auth());
  const ID = '22222222-2222-4222-8222-222222222222';

  it('lists cards by last four and balance behind discounts.read, never a code or hash', async () => {
    listGiftCards.mockResolvedValue({ cards: [CARD], total: 1 });
    getUserByEmail.mockResolvedValue(actor('standard', { discounts: { read: true } }));
    const response = await get('/api/gift-cards?limit=10&offset=0');

    expect(response.status).toBe(200);
    expect(listGiftCards).toHaveBeenCalledWith(10, 0);
    expect(response.body.meta).toMatchObject({ total: 1, hasMore: false });
    const text = JSON.stringify(response.body);
    expect(text).toContain(CARD.last4);
    expect(text).not.toContain(giftCards.hashCode(CODE));
    expect((await get('/api/gift-cards?limit=0')).status).toBe(400);

    getUserByEmail.mockResolvedValue(actor('standard', { orders: { write: true } }));
    expect((await get('/api/gift-cards')).status).toBe(403);
  });

  it('returns a card history, and 404 for an unknown card', async () => {
    getGiftCard.mockResolvedValueOnce(CARD);
    getGiftCardHistory.mockResolvedValue([{ id: 'l1', kind: 'issue', amountCents: 1200, orderId: null, createdAt: 1 }]);
    const ok = await get(`/api/gift-cards/${ID}/history`);
    expect(ok.status).toBe(200);
    expect(ok.body.data).toHaveLength(1);
    getGiftCard.mockResolvedValueOnce(null);
    expect((await get(`/api/gift-cards/${ID}/history`)).status).toBe(404);
    expect((await get('/api/gift-cards/not-a-uuid/history')).status).toBe(400);
  });

  it('serves the liability report in dollars behind reports.read', async () => {
    getGiftCardLiability.mockResolvedValue({
      outstandingCents: 4000, issuedCents: 5000, reloadedCents: 0, redeemedCents: 1000,
      voidedCents: 0, expiredCents: 0, adjustedCents: 0,
    });
    const ok = await get('/api/reports/gift-card-liability?from=2026-01-01&to=2026-01-31');
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ outstanding: 40, issued: 50, redeemed: 10 });
    getUserByEmail.mockResolvedValue(actor('standard', { orders: { write: true } }));
    expect((await get('/api/reports/gift-card-liability')).status).toBe(403);
  });

  it('emails the code on sale when the order has an email, without logging the body', async () => {
    const response = await pay({ giftCards: [{ amountCents: 2500 }], paymentMethod: 'Cash', customerEmail: 'buyer@example.com' });
    expect(response.status).toBe(201);
    const code = response.body.data.giftCardsIssued[0].code as string;
    expect(createMessageLog).toHaveBeenCalledTimes(1);
    expect(createMessageLog.mock.calls[0][0]).toMatchObject({ template: 'gift_card', recipient: 'buyer@example.com' });
    expect(JSON.stringify(createMessageLog.mock.calls)).not.toContain(code);
  });

  it('sends no email when the sale has no address', async () => {
    await pay({ giftCards: [{ amountCents: 2500 }], paymentMethod: 'Cash' });
    expect(createMessageLog).not.toHaveBeenCalled();
  });
});
