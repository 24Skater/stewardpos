import { expect, it } from 'vitest';
import { describeSqlite, seedUser, useFreshSqlite } from './sqliteHarness';
import { ConflictError, ValidationError } from '../../../utils/errors';

const PROGRAM = {
  name: 'Points',
  pointsPerDollar: 1,
  pointsRedemptionRate: 100,
  minPointsRedemption: 100,
  tiers: [{ name: 'Gold', minPoints: 1000, multiplier: 2 }],
};

describeSqlite('loyalty on SQLite', () => {
  const h = useFreshSqlite();

  async function setup() {
    const program = await h.adapter.saveLoyaltyProgram(PROGRAM);
    const customer = await h.adapter.createCustomer({ name: 'Ada', email: 'ada@example.com' });
    const order = await h.adapter.createOrder({ subtotal: 20, total: 20, paymentMethod: 'Cash' });
    return { program, customerId: String(customer.id), orderId: String(order.id) };
  }

  const rows = (sql: string, ...args: unknown[]) => h.db.prepare(sql).all(...args) as Array<Record<string, unknown>>;

  it('creates one program and updates it in place', async () => {
    expect(await h.adapter.getLoyaltyProgram()).toBeNull();
    const first = await h.adapter.saveLoyaltyProgram(PROGRAM);
    const second = await h.adapter.saveLoyaltyProgram({ ...PROGRAM, name: 'Perks', pointsPerDollar: 2 });
    expect(second.id).toBe(first.id);
    expect(await h.adapter.getLoyaltyProgram()).toMatchObject({ name: 'Perks', pointsPerDollar: 2, tiers: PROGRAM.tiers, isActive: true });
    expect(rows('SELECT id FROM loyalty_programs')).toHaveLength(1);
  });

  it('earns, redeems and keeps the balance equal to the ledger', async () => {
    const { customerId, orderId } = await setup();
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 300, orderId, orderTotalCents: 3000 });
    const after = await h.adapter.applyLoyaltyPoints({ customerId, type: 'redeem', points: -100, discountCents: 100 });
    expect(after).toMatchObject({ points: 200, lifetimePoints: 300, tier: 'standard' });
    expect(await h.adapter.getLoyaltyAccount(customerId)).toMatchObject({ points: 200, lifetimePoints: 300 });
    const ledger = rows('SELECT SUM(points) AS s FROM loyalty_transactions')[0];
    expect(Number(ledger.s)).toBe(200);
  });

  it('refuses to go below zero and writes nothing', async () => {
    const { customerId } = await setup();
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 50 });
    await expect(h.adapter.applyLoyaltyPoints({ customerId, type: 'redeem', points: -51 })).rejects.toBeInstanceOf(ConflictError);
    expect(rows('SELECT * FROM loyalty_transactions')).toHaveLength(1);
    expect(await h.adapter.getLoyaltyAccount(customerId)).toMatchObject({ points: 50 });
  });

  it('refuses any change before a program exists', async () => {
    const customer = await h.adapter.createCustomer({ name: 'Bo', email: 'bo@example.com' });
    await expect(h.adapter.applyLoyaltyPoints({ customerId: String(customer.id), type: 'earn', points: 5 })).rejects.toBeInstanceOf(ConflictError);
  });

  it('promotes to a tier at the lifetime threshold', async () => {
    const { customerId } = await setup();
    const balance = await h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 1000 });
    expect(balance.tier).toBe('Gold');
  });

  it('allows an order one earn and one redeem, not two', async () => {
    const { customerId, orderId } = await setup();
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 10, orderId });
    await expect(h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 10, orderId })).rejects.toThrow();
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'adjust', points: -2, orderId, description: 'return:r1' });
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'adjust', points: -2, orderId, description: 'return:r2' });
    const txns = await h.adapter.getLoyaltyOrderTransactions(orderId);
    expect(txns.map((t) => [t.type, t.points])).toEqual([['earn', 10], ['adjust', -2], ['adjust', -2]]);
    expect(txns[0].customerId).toBe(customerId);
  });

  it('emits loyalty.earned and loyalty.redeemed in the outbox, and nothing for adjust or expire', async () => {
    const { customerId } = await setup();
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 200 });
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'redeem', points: -100, discountCents: 100 });
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'adjust', points: -10 });
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'expire', points: -90 });
    const events = rows('SELECT event_type, payload FROM outbox_events ORDER BY created_at, rowid');
    expect(events.map((e) => e.event_type).filter((t) => t.startsWith('loyalty.'))).toEqual(['loyalty.earned', 'loyalty.redeemed']);
    expect(JSON.parse(String(events[1].payload))).toMatchObject({ customerId, points: 100, discountCents: 100, balance: 100 });
  });

  it('debits redeemed points inside createOrder, and a second sale for the same balance is a 409 that saves nothing', async () => {
    const { customerId } = await setup();
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 500 });
    const sale = { items: [], subtotal: 10, total: 5, paymentMethod: 'Cash', loyaltyRedemption: { customerId, points: 500, discountCents: 500 } };

    const first = await h.adapter.createOrder(sale);
    await expect(h.adapter.createOrder(sale)).rejects.toMatchObject({ statusCode: 409, code: 'LOYALTY_INSUFFICIENT_POINTS' });

    expect(await h.adapter.getLoyaltyAccount(customerId)).toMatchObject({ points: 0 });
    const redeems = rows("SELECT order_id, points, discount_amount_cents FROM loyalty_transactions WHERE transaction_type = 'redeem'");
    expect(redeems).toEqual([{ order_id: String(first.id), points: -500, discount_amount_cents: 500 }]);
    // The refused sale left no order behind: the setup order, the first sale, nothing else.
    expect(rows('SELECT id FROM orders')).toHaveLength(2);
    const redeemedEvents = rows("SELECT payload FROM outbox_events WHERE event_type = 'loyalty.redeemed'");
    expect(redeemedEvents).toHaveLength(1);
    expect(JSON.parse(String(redeemedEvents[0].payload))).toMatchObject({ orderId: String(first.id), points: 500 });
  });

  it('lists only accounts idle past the cutoff that still hold points', async () => {
    const { customerId } = await setup();
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 40 });
    expect(await h.adapter.listIdleLoyaltyAccounts(Date.now() - 1000)).toEqual([]);
    h.db.prepare('UPDATE customer_loyalty SET last_earn_at = ?').run(1000);
    expect(await h.adapter.listIdleLoyaltyAccounts(5000)).toEqual([{ customerId, points: 40 }]);
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'expire', points: -40 });
    expect(await h.adapter.listIdleLoyaltyAccounts(5000)).toEqual([]);
  });

  it('stores an external id on the customer', async () => {
    const customer = await h.adapter.createCustomer({ name: 'Cy', email: 'cy@example.com' });
    const id = String(customer.id);
    expect(await h.adapter.getExternalLoyaltyId(id)).toBeNull();
    expect(await h.adapter.setExternalLoyaltyId(id, 'ext-9')).toBe(true);
    expect(await h.adapter.getExternalLoyaltyId(id)).toBe('ext-9');
    expect(await h.adapter.setExternalLoyaltyId('missing', 'x')).toBe(false);
    expect(await h.adapter.getExternalLoyaltyId('missing')).toBeNull();
  });

  it('goes with the customer when they are archived', async () => {
    const { customerId } = await setup();
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 40 });
    await h.adapter.archiveCustomer(customerId, await seedUser(h.adapter, 'mgr@example.com'), 'test');
    expect(rows('SELECT * FROM customer_loyalty')).toHaveLength(0);
  });
});
