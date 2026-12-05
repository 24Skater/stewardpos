import { beforeEach, expect, it, vi } from 'vitest';
import { describeSqlite, seedProduct, seedUser, useFreshSqlite, DEFAULT_ORG, MAIN_REGISTER } from '../../adapters/db/__tests__/sqliteHarness';

/** Cancelling pickup orders on a real SQLite database with a fake card terminal. */

const refundCharge = vi.fn();
const getChargeStatus = vi.fn();
const cancelCharge = vi.fn();
vi.mock('../terminalGateway', () => ({
  resolveTerminal: async () => ({ terminal: { refundCharge, getChargeStatus, cancelCharge }, provider: 'stripe' }),
}));

const { cancelPickupOrder } = await import('../pickupCancel');

beforeEach(() => {
  vi.clearAllMocks();
  refundCharge.mockImplementation(async (r: { amount: number }) => ({ refundId: 're_1', status: 'succeeded', amount: r.amount }));
});

describeSqlite('cancelPickupOrder', () => {
  const h = useFreshSqlite();

  async function inbound(extra: Record<string, unknown> = {}) {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 20);
    const order = await h.adapter.createOrder({
      items: [{ productId, variantId, nameSnapshot: 'Widget', quantity: 2, unitPrice: 5, lineDiscount: 0, lineTotal: 10 }],
      subtotal: 10, total: 10, paymentMethod: 'Pay at pickup', payments: [], orgId: DEFAULT_ORG,
      externalSource: 'shop', externalId: 'A-1', customerName: 'Ada', fulfillmentStatus: 'READY', pickupCode: 'ABC234', paid: false,
      ...extra,
    });
    return { id: order.id as string, variantId };
  }
  const stock = (variantId: string) => (h.db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(variantId) as { stock: number }).stock;
  const events = () =>
    (h.db.prepare("SELECT payload FROM outbox_events WHERE event_type = 'order.status_changed'").all() as Array<{ payload: string }>).map((e) => JSON.parse(e.payload));
  const payInput = (method: string, reference?: string) => ({
    payments: [{ method, amount: 10, ...(reference ? { reference } : {}) }],
    paymentMethod: method, registerId: MAIN_REGISTER, drawerSessionId: null, giftCardActorId: null,
  });
  /** A card order paid through an attempt, the way /pay leaves it. */
  async function paidByCard(amountCents = 1000) {
    const o = await inbound();
    const attempt = await h.adapter.createPaymentAttempt({ registerId: MAIN_REGISTER, amountCents, currency: 'USD', provider: 'stripe', cartSnapshot: { pickupOrderId: o.id } });
    await h.adapter.updatePaymentAttempt(attempt.id, { chargeId: 'ch_1', status: 'authorized' });
    await h.adapter.payPickupOrder(o.id, payInput('card', 'ch_1'));
    await h.adapter.updatePaymentAttempt(attempt.id, { status: 'completed', orderId: o.id });
    return o;
  }

  it('cancels an unpaid order, puts the stock back and says nobody is owed', async () => {
    const o = await inbound();
    expect(stock(o.variantId)).toBe(18);
    const out = await cancelPickupOrder(h.adapter, o.id, await seedUser(h.adapter, 'cashier@example.com'));
    expect(out).toMatchObject({ alreadyCancelled: false, refund: 'none', refundedCents: 0 });
    expect(out.order.fulfillmentStatus).toBe('CANCELED');
    expect(stock(o.variantId)).toBe(20);
    expect(events()).toEqual([expect.objectContaining({ from: 'READY', to: 'CANCELED', paid: false, refund: 'none' })]);
    expect(refundCharge).not.toHaveBeenCalled();
  });

  it('records a cash refund for a paid cash order without calling the terminal', async () => {
    const o = await inbound();
    await h.adapter.payPickupOrder(o.id, payInput('cash'));
    const out = await cancelPickupOrder(h.adapter, o.id, await seedUser(h.adapter, 'cashier@example.com'));
    expect(out).toMatchObject({ refund: 'store', refundedCents: 1000 });
    expect(refundCharge).not.toHaveBeenCalled();
    expect(h.db.prepare('SELECT payment_method, amount_cents, status FROM refund_transactions WHERE order_id = ?').all(o.id)).toEqual([
      { payment_method: 'cash', amount_cents: 1000, status: 'completed' },
    ]);
  });

  it('refunds a paid card order once for the captured amount, however often it is cancelled', async () => {
    const o = await paidByCard();
    const first = await cancelPickupOrder(h.adapter, o.id);
    const second = await cancelPickupOrder(h.adapter, o.id);
    expect(first).toMatchObject({ refund: 'store', refundedCents: 1000 });
    expect(second).toMatchObject({ alreadyCancelled: true, refundedCents: 0 });
    expect(refundCharge).toHaveBeenCalledTimes(1);
    expect(refundCharge).toHaveBeenCalledWith({ chargeId: 'ch_1', amount: 1000, idempotencyKey: `pickup-cancel:${o.id}:ch_1` });
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM refund_transactions WHERE order_id = ?').get(o.id)).toEqual({ n: 1 });
    expect(events()).toHaveLength(1);
    expect(stock(o.variantId)).toBe(20);
  });

  it('refunds once when several cancels arrive at the same time', async () => {
    const o = await paidByCard();
    refundCharge.mockImplementation(async (r: { amount: number }) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { refundId: 're_1', status: 'succeeded', amount: r.amount };
    });
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => cancelPickupOrder(h.adapter, o.id)));
    expect(refundCharge).toHaveBeenCalledTimes(1);
    const done = results.filter((r) => r.status === 'fulfilled' && !r.value.alreadyCancelled);
    expect(done).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ statusCode: 409, code: 'CANCEL_IN_PROGRESS' });
    }
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM refund_transactions WHERE order_id = ?').get(o.id)).toEqual({ n: 1 });
    expect(stock(o.variantId)).toBe(20);
    expect(events()).toHaveLength(1);
  });

  it('leaves the order open and retryable when the processor declines, then refunds once on retry', async () => {
    const o = await paidByCard();
    refundCharge.mockResolvedValueOnce({ refundId: 're_x', status: 'failed', amount: 1000, failureReason: 'lost' });
    await expect(cancelPickupOrder(h.adapter, o.id)).rejects.toMatchObject({ statusCode: 422 });
    expect((await h.adapter.getOrderById(o.id)).fulfillmentStatus).toBe('READY');
    expect(stock(o.variantId)).toBe(18);
    await expect(cancelPickupOrder(h.adapter, o.id)).resolves.toMatchObject({ refund: 'store' });
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM refund_transactions WHERE order_id = ?').get(o.id)).toEqual({ n: 1 });
  });

  it('leaves the order open when the processor throws on the refund', async () => {
    const o = await paidByCard();
    refundCharge.mockRejectedValueOnce(new Error('network down'));
    await expect(cancelPickupOrder(h.adapter, o.id)).rejects.toMatchObject({ statusCode: 422 });
    expect((await h.adapter.getOrderById(o.id)).fulfillmentStatus).toBe('READY');
  });

  it('refuses when the recorded payments add up to more than the order total', async () => {
    const o = await inbound();
    await h.adapter.payPickupOrder(o.id, payInput('cash'));
    h.db.prepare('UPDATE payments SET amount_cents = 1500 WHERE order_id = ?').run(o.id);
    await expect(cancelPickupOrder(h.adapter, o.id)).rejects.toMatchObject({ statusCode: 422 });
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM refund_transactions WHERE order_id = ?').get(o.id)).toEqual({ n: 0 });
  });

  it('refuses a card payment whose charge does not match what was captured', async () => {
    const o = await paidByCard(900);
    await expect(cancelPickupOrder(h.adapter, o.id)).rejects.toMatchObject({ statusCode: 422 });
    expect(refundCharge).not.toHaveBeenCalled();
    expect((await h.adapter.getOrderById(o.id)).fulfillmentStatus).toBe('READY');
  });

  it('refuses when the processor refunds a different amount than was captured', async () => {
    const o = await paidByCard();
    refundCharge.mockResolvedValue({ refundId: 're_1', status: 'succeeded', amount: 500 });
    await expect(cancelPickupOrder(h.adapter, o.id)).rejects.toMatchObject({ statusCode: 422 });
    expect((await h.adapter.getOrderById(o.id)).fulfillmentStatus).toBe('READY');
  });

  it('refunds a shop-defined payment type back to the same type, by name, with no processor call', async () => {
    const venmo = await h.adapter.createTenderType({ name: 'Venmo', enabled: true, referenceMode: 'optional', referenceLabel: null });
    const o = await inbound();
    await h.adapter.payPickupOrder(o.id, {
      payments: [{ method: 'custom', amount: 10, reference: '@shop', tenderTypeId: venmo.id, tenderName: 'Venmo' }],
      paymentMethod: 'Venmo', registerId: MAIN_REGISTER, drawerSessionId: null, giftCardActorId: null,
    });
    await expect(cancelPickupOrder(h.adapter, o.id)).resolves.toMatchObject({ refund: 'store', refundedCents: 1000 });
    expect(refundCharge).not.toHaveBeenCalled();
    expect(h.db.prepare('SELECT payment_method, amount_cents FROM refund_transactions WHERE order_id = ?').all(o.id)).toEqual([{ payment_method: 'Venmo', amount_cents: 1000 }]);
  });

  it('records a refund to a payment type with no name snapshot as custom', async () => {
    const venmo = await h.adapter.createTenderType({ name: 'Venmo', enabled: true, referenceMode: 'none', referenceLabel: null });
    const o = await inbound();
    await h.adapter.payPickupOrder(o.id, {
      payments: [{ method: 'custom', amount: 10, tenderTypeId: venmo.id, tenderName: 'Venmo' }],
      paymentMethod: 'Venmo', registerId: MAIN_REGISTER, drawerSessionId: null, giftCardActorId: null,
    });
    h.db.prepare('UPDATE payments SET tender_name = NULL WHERE order_id = ?').run(o.id);
    await cancelPickupOrder(h.adapter, o.id);
    expect(h.db.prepare('SELECT payment_method FROM refund_transactions WHERE order_id = ?').all(o.id)).toEqual([{ payment_method: 'custom' }]);
  });

  it('refuses a tender it cannot return automatically before moving any money', async () => {
    const o = await inbound();
    await h.adapter.payPickupOrder(o.id, payInput('zelle'));
    h.db.prepare("UPDATE payments SET method = 'gift_card' WHERE order_id = ?").run(o.id);
    await expect(cancelPickupOrder(h.adapter, o.id)).rejects.toMatchObject({ statusCode: 422 });
    expect((await h.adapter.getOrderById(o.id)).fulfillmentStatus).toBe('READY');
  });

  it('cancels an externally paid order with no local refund and says the sender refunds', async () => {
    const o = await inbound({ paid: true, externalPaidCents: 1000 });
    const out = await cancelPickupOrder(h.adapter, o.id);
    expect(out).toMatchObject({ refund: 'external', refundedCents: 0 });
    expect(refundCharge).not.toHaveBeenCalled();
    expect(events()).toEqual([expect.objectContaining({ to: 'CANCELED', paid: true, refund: 'external' })]);
  });

  it('refuses a paid order that has no payment record and no external payment', async () => {
    const o = await inbound({ paid: true });
    await expect(cancelPickupOrder(h.adapter, o.id)).rejects.toMatchObject({ statusCode: 422 });
  });

  it('cancels from every status before hand-over and refuses PICKED_UP, COMPLETED and unknown orders', async () => {
    for (const status of ['SUBMITTED', 'CONFIRMED', 'AWAITING_PICKUP']) {
      const o = await inbound({ fulfillmentStatus: status, externalId: `X-${status}` });
      await expect(cancelPickupOrder(h.adapter, o.id)).resolves.toMatchObject({ alreadyCancelled: false });
    }
    for (const status of ['PICKED_UP', 'COMPLETED']) {
      const o = await inbound({ fulfillmentStatus: status, externalId: `Y-${status}` });
      await expect(cancelPickupOrder(h.adapter, o.id)).rejects.toMatchObject({ statusCode: 409 });
      expect((await h.adapter.getOrderById(o.id)).fulfillmentStatus).toBe(status);
    }
    await expect(cancelPickupOrder(h.adapter, '00000000-0000-0000-0000-00000000dead')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('cancels a pending reader charge and fails the attempt cleanly', async () => {
    const o = await inbound();
    const a = await h.adapter.createPaymentAttempt({ registerId: MAIN_REGISTER, amountCents: 1000, currency: 'USD', provider: 'stripe', cartSnapshot: { pickupOrderId: o.id } });
    await h.adapter.updatePaymentAttempt(a.id, { chargeId: 'ch_p' });
    getChargeStatus.mockResolvedValue({ chargeId: 'ch_p', status: 'pending' });
    await cancelPickupOrder(h.adapter, o.id);
    expect(cancelCharge).toHaveBeenCalledWith('ch_p');
    expect((await h.adapter.getPaymentAttemptById(a.id))?.status).toBe('cancelled');
    expect(refundCharge).not.toHaveBeenCalled();
  });

  it('marks a pending attempt with no charge cancelled, and keeps the order if the reader will not release the charge', async () => {
    const o = await inbound();
    await h.adapter.createPaymentAttempt({ registerId: MAIN_REGISTER, amountCents: 1000, currency: 'USD', provider: 'stripe', cartSnapshot: { pickupOrderId: o.id } });
    await cancelPickupOrder(h.adapter, o.id);
    expect(h.db.prepare('SELECT status FROM payment_attempts').all()).toEqual([{ status: 'cancelled' }]);

    const stuck = await inbound({ externalId: 'B-2' });
    const a = await h.adapter.createPaymentAttempt({ registerId: MAIN_REGISTER, amountCents: 1000, currency: 'USD', provider: 'stripe', cartSnapshot: { pickupOrderId: stuck.id } });
    await h.adapter.updatePaymentAttempt(a.id, { chargeId: 'ch_s' });
    getChargeStatus.mockResolvedValue({ chargeId: 'ch_s', status: 'pending' });
    cancelCharge.mockRejectedValueOnce(new Error('reader offline'));
    await expect(cancelPickupOrder(h.adapter, stuck.id)).rejects.toMatchObject({ statusCode: 409 });
    expect((await h.adapter.getOrderById(stuck.id)).fulfillmentStatus).toBe('READY');
  });

  it('refunds a charge the customer approved on the reader but that was never applied to the order', async () => {
    const o = await inbound();
    const a = await h.adapter.createPaymentAttempt({ registerId: MAIN_REGISTER, amountCents: 1000, currency: 'USD', provider: 'stripe', cartSnapshot: { pickupOrderId: o.id } });
    await h.adapter.updatePaymentAttempt(a.id, { chargeId: 'ch_late' });
    getChargeStatus.mockResolvedValue({ chargeId: 'ch_late', status: 'approved' });
    const out = await cancelPickupOrder(h.adapter, o.id);
    expect(out).toMatchObject({ refund: 'store', refundedCents: 1000 });
    expect(refundCharge).toHaveBeenCalledWith(expect.objectContaining({ chargeId: 'ch_late', amount: 1000 }));
    expect((await h.adapter.getPaymentAttemptById(a.id))?.status).toBe('cancelled');
  });

  it('cannot be paid while a cancel holds the claim', async () => {
    const o = await inbound();
    expect(await h.adapter.claimPickupCancel(o.id, Date.now())).toBe(true);
    expect(await h.adapter.claimPickupCancel(o.id, Date.now())).toBe(false);
    await expect(h.adapter.payPickupOrder(o.id, payInput('cash'))).rejects.toMatchObject({ statusCode: 409 });
    expect(await h.adapter.claimPickupCancel(o.id, Date.now() + 10 * 60 * 1000)).toBe(true);
    await h.adapter.releasePickupCancel(o.id);
    await expect(h.adapter.payPickupOrder(o.id, payInput('cash'))).resolves.toBeUndefined();
  });

  it('refuses to finish a cancel that holds no claim', async () => {
    const o = await inbound();
    await expect(h.adapter.completePickupCancel(o.id, 'none')).rejects.toMatchObject({ statusCode: 409 });
  });
});
