import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { PoolClient } from 'pg';
import { connect, type Harness } from './harness';
import { DEFAULT_ORG_ID, runWithOrg } from '../../../../services/orgContext';
import { ConflictError, NotFoundError, ValidationError } from '../../../../utils/errors';
import { generateCode, hashCode } from '../../../../services/giftCards';

/**
 * Gift cards against a real Postgres. The point of this file is concurrency: redemption locks the
 * card row (SELECT ... FOR UPDATE) and re-reads the ledger sum, so two sales cannot both spend the
 * same balance. Rows are found by the ids this file created, never by position.
 */
let h: Harness;
const cardIds: string[] = [];
const orderIds: string[] = [];
const NOW = Date.now();
const DAY = 86_400_000;

beforeAll(async () => {
  h = await connect();
}, 30_000);

afterAll(async () => {
  await h.query('DELETE FROM outbox_events WHERE payload->>\'id\' = ANY($1)', [cardIds]);
  await h.query('DELETE FROM gift_card_ledger WHERE gift_card_id = ANY($1::uuid[])', [cardIds]);
  await h.query('DELETE FROM gift_cards WHERE id = ANY($1::uuid[])', [cardIds]);
  await h.query('DELETE FROM orders WHERE id = ANY($1::uuid[])', [orderIds]);
  await h.close();
});

async function issue(amountCents = 10_000, expiresAt: number | null = null) {
  const code = generateCode();
  const card = await h.adapter.createGiftCard({
    codeHash: hashCode(code), last4: code.slice(-4), amountCents, expiresAt, actorId: null,
  });
  cardIds.push(card.id);
  return { code, card };
}

const redeem = (cardId: string, amountCents: number, nowMs = NOW) =>
  h.adapter.redeemGiftCard({ cardId, amountCents, orderId: null, actorId: null, nowMs });

async function ledgerSum(id: string): Promise<number> {
  const r = await h.query('SELECT COALESCE(SUM(amount_cents), 0) AS s FROM gift_card_ledger WHERE gift_card_id = $1', [id]);
  return Number(r.rows[0].s);
}

async function kinds(id: string): Promise<string[]> {
  const r = await h.query('SELECT kind FROM gift_card_ledger WHERE gift_card_id = $1 ORDER BY created_at, id', [id]);
  return r.rows.map((row) => String(row.kind));
}

describe('gift cards', () => {
  it('stores only the hash and last four, never the code', async () => {
    const { code, card } = await issue();
    const row = await h.query('SELECT * FROM gift_cards WHERE id = $1', [card.id]);
    expect(row.rows[0].code_hash.trim()).toBe(hashCode(code));
    expect(row.rows[0].last4).toBe(code.slice(-4));
    expect(JSON.stringify(row.rows)).not.toContain(code);
    const ledger = await h.query('SELECT * FROM gift_card_ledger WHERE gift_card_id = $1', [card.id]);
    expect(JSON.stringify(ledger.rows)).not.toContain(code);
    const events = await h.query("SELECT payload FROM outbox_events WHERE payload->>'id' = $1", [card.id]);
    expect(events.rows).toHaveLength(1);
    expect(JSON.stringify(events.rows)).not.toContain(code);
    expect(await h.adapter.findGiftCardByHash(hashCode(code))).toMatchObject({ id: card.id });
  });

  it('keeps the balance equal to the ledger sum (BIGINT sums read back as numbers)', async () => {
    const { card } = await issue(10_000);
    await h.adapter.reloadGiftCard(card.id, 2_500, null, NOW);
    const after = await redeem(card.id, 4_000);
    expect(after.balanceCents).toBe(8_500);
    expect(typeof after.balanceCents).toBe('number');
    expect(await ledgerSum(card.id)).toBe(8_500);
    expect((await h.adapter.getGiftCard(card.id))?.balanceCents).toBe(8_500);
    expect(await h.adapter.getGiftCard('00000000-0000-0000-0000-00000000dead')).toBeNull();
  });

  it('refuses to overdraw or redeem an unknown card', async () => {
    const { card } = await issue(1_000);
    await expect(redeem(card.id, 1_001)).rejects.toBeInstanceOf(ValidationError);
    await expect(redeem('00000000-0000-0000-0000-00000000dead', 1)).rejects.toBeInstanceOf(NotFoundError);
    expect(await ledgerSum(card.id)).toBe(1_000);
  });

  it('cannot be overdrawn by two concurrent redemptions', async () => {
    const { card } = await issue(10_000);
    const results = await Promise.allSettled([redeem(card.id, 6_000), redeem(card.id, 6_000)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failure = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(failure.reason).toBeInstanceOf(ValidationError);
    expect(await ledgerSum(card.id)).toBe(4_000);
  });

  it('cannot be overdrawn by many concurrent redemptions that each fit alone', async () => {
    const { card } = await issue(5_000);
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => redeem(card.id, 1_000)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    expect(await ledgerSum(card.id)).toBe(0);
    expect((await kinds(card.id)).filter((k) => k === 'redeem')).toHaveLength(5);
  });

  it('makes a second client wait for the first one open transaction, then re-read the balance', async () => {
    const { card } = await issue(10_000);
    const pool = (h.adapter as unknown as { pool: { connect: () => Promise<PoolClient> } }).pool;
    // The client takes the org it was checked out in, as the adapter's own transactions do.
    const a = await runWithOrg(DEFAULT_ORG_ID, () => pool.connect());
    try {
      await a.query('BEGIN');
      await h.adapter.redeemGiftCardTx(a, { cardId: card.id, amountCents: 6_000, orderId: null, actorId: null, nowMs: NOW });

      // Blocks on A's row lock; it must not read the stale 10,000.
      let settled = false;
      const b = redeem(card.id, 6_000).finally(() => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(settled).toBe(false);

      await a.query('COMMIT');
      await expect(b).rejects.toBeInstanceOf(ValidationError);
      expect(await ledgerSum(card.id)).toBe(4_000);
    } finally {
      a.release();
    }
  });

  it('rolls a redemption back with the caller transaction', async () => {
    const { card } = await issue(5_000);
    const pool = (h.adapter as unknown as { pool: { connect: () => Promise<PoolClient> } }).pool;
    // The client takes the org it was checked out in, as the adapter's own transactions do.
    const a = await runWithOrg(DEFAULT_ORG_ID, () => pool.connect());
    try {
      await a.query('BEGIN');
      await h.adapter.redeemGiftCardTx(a, { cardId: card.id, amountCents: 3_000, orderId: null, actorId: null, nowMs: NOW });
      await a.query('ROLLBACK');
    } finally {
      a.release();
    }
    expect(await ledgerSum(card.id)).toBe(5_000);
    const events = await h.query("SELECT 1 FROM outbox_events WHERE payload->>'id' = $1 AND event_type = 'gift_card.redeemed'", [card.id]);
    expect(events.rows).toHaveLength(0);
  });

  it('links a redemption to its order', async () => {
    const { card } = await issue(5_000);
    const order = await h.adapter.createOrder({ items: [], subtotal: 20, total: 20, paymentMethod: 'Cash' });
    orderIds.push(String(order.id));
    await h.adapter.redeemGiftCard({ cardId: card.id, amountCents: 2_000, orderId: String(order.id), actorId: null, nowMs: NOW });
    const row = await h.query("SELECT order_id FROM gift_card_ledger WHERE gift_card_id = $1 AND kind = 'redeem'", [card.id]);
    expect(row.rows[0].order_id).toBe(order.id);
  });

  it('voids an unredeemed card, then refuses redeem, reload and a second void', async () => {
    const { card } = await issue(7_000);
    const voided = await h.adapter.voidGiftCard(card.id, null);
    expect(voided).toMatchObject({ status: 'void', balanceCents: 0 });
    expect(await kinds(card.id)).toEqual(['issue', 'void']);
    await expect(redeem(card.id, 1)).rejects.toBeInstanceOf(ConflictError);
    await expect(h.adapter.reloadGiftCard(card.id, 1, null, NOW)).rejects.toBeInstanceOf(ConflictError);
    await expect(h.adapter.voidGiftCard(card.id, null)).rejects.toBeInstanceOf(ConflictError);
  });

  it('refuses to void after any redemption', async () => {
    const { card } = await issue(1_000);
    await redeem(card.id, 1_000);
    await expect(h.adapter.voidGiftCard(card.id, null)).rejects.toThrow('redeemed');
    await expect(h.adapter.voidGiftCard('00000000-0000-0000-0000-00000000dead', null)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('refuses a card past its date, and the sweep expires it', async () => {
    const { card } = await issue(3_000, NOW + DAY);
    await expect(redeem(card.id, 100, NOW + DAY)).rejects.toThrow('expired');
    const spent = await issue(500, NOW + DAY);
    await redeem(spent.card.id, 500);

    expect(await h.adapter.expireGiftCards(NOW + DAY)).toBeGreaterThanOrEqual(2);
    expect(await h.adapter.getGiftCard(card.id)).toMatchObject({ status: 'expired', balanceCents: 0 });
    expect(await kinds(card.id)).toEqual(['issue', 'expire']);
    expect(await kinds(spent.card.id)).toEqual(['issue', 'redeem']);
    await expect(redeem(card.id, 1)).rejects.toThrow('expired');
    await expect(h.adapter.reloadGiftCard(card.id, 1, null, NOW)).rejects.toBeInstanceOf(ConflictError);
  });

  it('emits issued, redeemed and voided events', async () => {
    const { card } = await issue(2_000);
    await redeem(card.id, 500);
    const other = await issue(100);
    await h.adapter.voidGiftCard(other.card.id, null);
    const types = async (id: string) =>
      (await h.query("SELECT event_type FROM outbox_events WHERE payload->>'id' = $1 ORDER BY created_at, id", [id]))
        .rows.map((r) => r.event_type);
    expect((await types(card.id)).sort()).toEqual(['gift_card.issued', 'gift_card.redeemed']);
    expect((await types(other.card.id)).sort()).toEqual(['gift_card.issued', 'gift_card.voided']);
  });

  it('enforces the ledger sign and status constraints in the database', async () => {
    const { card } = await issue();
    const insert = (kind: string, cents: number) =>
      h.query('INSERT INTO gift_card_ledger (gift_card_id, kind, amount_cents) VALUES ($1, $2, $3)', [card.id, kind, cents]);
    await expect(insert('redeem', 5)).rejects.toThrow();
    await expect(insert('issue', -5)).rejects.toThrow();
    await expect(insert('bogus', 5)).rejects.toThrow();
    await expect(h.query("UPDATE gift_cards SET status = 'bogus' WHERE id = $1", [card.id])).rejects.toThrow();
  });
});
