import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, tag, type Harness } from './harness';
import { ConflictError, ValidationError } from '../../../../utils/errors';
import type { LoyaltyProgram } from '../../loyaltyLedger';

/**
 * Loyalty against a real Postgres. The point is the account row lock: two redemptions racing for
 * the same balance cannot both succeed. The store has one program, so the file saves its own and
 * restores whatever was there. Rows are found by the ids this file created.
 */
let h: Harness;
const mark = tag();
const customerIds: string[] = [];
const orderIds: string[] = [];
let previous: LoyaltyProgram | null = null;

const PROGRAM = {
  name: `${mark} program`,
  pointsPerDollar: 1,
  pointsRedemptionRate: 100,
  minPointsRedemption: 100,
  tiers: [{ name: 'Gold', minPoints: 1000, multiplier: 2 }],
};

beforeAll(async () => {
  h = await connect();
  previous = await h.adapter.getLoyaltyProgram();
  await h.adapter.saveLoyaltyProgram(PROGRAM);
}, 30_000);

afterAll(async () => {
  const accounts = `SELECT id FROM customer_loyalty WHERE customer_id = ANY($1::uuid[])`;
  await h.query(`DELETE FROM loyalty_transactions WHERE customer_loyalty_id IN (${accounts})`, [customerIds]);
  await h.query('DELETE FROM customer_loyalty WHERE customer_id = ANY($1::uuid[])', [customerIds]);
  await h.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [customerIds]);
  await h.query('DELETE FROM orders WHERE id = ANY($1::uuid[])', [orderIds]);
  await h.query("DELETE FROM outbox_events WHERE event_type LIKE 'loyalty.%' AND payload->>'customerId' = ANY($1)", [customerIds]);
  if (previous) {
    await h.adapter.saveLoyaltyProgram(previous);
  } else {
    await h.query('DELETE FROM loyalty_programs WHERE name = $1', [PROGRAM.name]);
  }
  await h.close();
});

async function customer(): Promise<string> {
  const c = await h.adapter.createCustomer({ name: `${mark} Ada`, email: `${mark}-${customerIds.length}@example.com` });
  customerIds.push(String(c.id));
  return String(c.id);
}

async function order(): Promise<string> {
  const o = await h.adapter.createOrder({ items: [], subtotal: 20, total: 20, paymentMethod: 'Cash' });
  orderIds.push(String(o.id));
  return String(o.id);
}

describe('loyalty', () => {
  it('earns and redeems, with the balance equal to the ledger', async () => {
    const customerId = await customer();
    const orderId = await order();
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 300, orderId, orderTotalCents: 3000 });
    const after = await h.adapter.applyLoyaltyPoints({ customerId, type: 'redeem', points: -100, discountCents: 100 });
    expect(after).toMatchObject({ points: 200, lifetimePoints: 300, tier: 'standard' });
    const sum = await h.query(
      'SELECT COALESCE(SUM(t.points), 0) AS s FROM loyalty_transactions t JOIN customer_loyalty cl ON cl.id = t.customer_loyalty_id WHERE cl.customer_id = $1',
      [customerId]
    );
    expect(Number(sum.rows[0].s)).toBe(200);
    expect(await h.adapter.getLoyaltyAccount(customerId)).toMatchObject({ points: 200 });
  });

  it('never lets two racing redemptions spend the same balance', async () => {
    const customerId = await customer();
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 150 });
    const results = await Promise.allSettled([
      h.adapter.applyLoyaltyPoints({ customerId, type: 'redeem', points: -100 }),
      h.adapter.applyLoyaltyPoints({ customerId, type: 'redeem', points: -100 }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(ConflictError);
    expect(await h.adapter.getLoyaltyAccount(customerId)).toMatchObject({ points: 50 });
  });

  it('gives exactly one of two concurrent orders redeeming the same full balance the discount, and rolls the other back', async () => {
    const customerId = await customer();
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 500 });
    const sale = { items: [], subtotal: 10, total: 5, paymentMethod: 'Cash', loyaltyRedemption: { customerId, points: 500, discountCents: 500 } };

    const results = await Promise.allSettled([h.adapter.createOrder(sale), h.adapter.createOrder(sale)]);
    for (const r of results) if (r.status === 'fulfilled') orderIds.push(String(r.value.id));

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(failed.reason).toMatchObject({ statusCode: 409, code: 'LOYALTY_INSUFFICIENT_POINTS' });
    expect(await h.adapter.getLoyaltyAccount(customerId)).toMatchObject({ points: 0 });
    const redeems = await h.query(
      `SELECT t.order_id FROM loyalty_transactions t JOIN customer_loyalty cl ON cl.id = t.customer_loyalty_id
        WHERE cl.customer_id = $1 AND t.transaction_type = 'redeem'`,
      [customerId]
    );
    expect(redeems.rows).toHaveLength(1);
    expect(redeems.rows[0].order_id).toBe(orderIds[orderIds.length - 1]);
  });

  it('allows an order one earn, writes events for earn and redeem only, and promotes tiers', async () => {
    const customerId = await customer();
    const orderId = await order();
    const balance = await h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 1000, orderId });
    expect(balance.tier).toBe('Gold');
    await expect(h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 5, orderId })).rejects.toThrow();
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'adjust', points: -10, orderId, description: 'return:r1' });
    expect((await h.adapter.getLoyaltyOrderTransactions(orderId)).map((t) => t.type)).toEqual(['earn', 'adjust']);
    const events = await h.query("SELECT event_type FROM outbox_events WHERE payload->>'customerId' = $1", [customerId]);
    expect(events.rows.map((r) => r.event_type)).toEqual(['loyalty.earned']);
  });

  it('lists idle accounts and stores an external id', async () => {
    const customerId = await customer();
    await h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: 40 });
    await h.query("UPDATE customer_loyalty SET last_earn_at = '2000-01-01' WHERE customer_id = $1", [customerId]);
    const idle = await h.adapter.listIdleLoyaltyAccounts(Date.UTC(2001, 0, 1));
    expect(idle.find((a) => a.customerId === customerId)).toEqual({ customerId, points: 40 });
    expect(await h.adapter.setExternalLoyaltyId(customerId, 'ext-1')).toBe(true);
    expect(await h.adapter.getExternalLoyaltyId(customerId)).toBe('ext-1');
  });

  it('refuses an earn with the wrong sign', async () => {
    const customerId = await customer();
    await expect(h.adapter.applyLoyaltyPoints({ customerId, type: 'earn', points: -5 })).rejects.toBeInstanceOf(ValidationError);
  });
});
