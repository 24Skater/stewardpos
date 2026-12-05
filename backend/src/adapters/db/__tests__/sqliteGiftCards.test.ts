import { expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { describeSqlite, useFreshSqlite } from './sqliteHarness';
import { ConflictError, DatabaseError, NotFoundError, ValidationError } from '../../../utils/errors';
import { generateCode, hashCode } from '../../../services/giftCards';

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;

describeSqlite('gift cards on SQLite', () => {
  const h = useFreshSqlite();

  async function issue(amountCents = 10_000, expiresAt: number | null = null) {
    const code = generateCode();
    const card = await h.adapter.createGiftCard({ codeHash: hashCode(code), last4: code.slice(-4), amountCents, expiresAt, actorId: null });
    return { code, card };
  }

  const redeem = (cardId: string, amountCents: number, orderId: string | null = null, nowMs = NOW) =>
    h.adapter.redeemGiftCard({ cardId, amountCents, orderId, actorId: null, nowMs });

  const ledgerSum = (id: string) =>
    Number((h.db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS s FROM gift_card_ledger WHERE gift_card_id = ?').get(id) as { s: number }).s);

  const kinds = (id: string) =>
    (h.db.prepare('SELECT kind FROM gift_card_ledger WHERE gift_card_id = ? ORDER BY rowid').all(id) as { kind: string }[]).map((r) => r.kind);

  it('never stores the plaintext code, only its hash and last four', async () => {
    const { code, card } = await issue();
    const rows = [
      ...h.db.prepare('SELECT * FROM gift_cards').all(),
      ...h.db.prepare('SELECT * FROM gift_card_ledger').all(),
      ...h.db.prepare('SELECT payload FROM outbox_events').all(),
    ];
    expect(JSON.stringify(rows)).not.toContain(code);
    expect(h.db.prepare('SELECT code_hash, last4 FROM gift_cards WHERE id = ?').get(card.id)).toEqual({
      code_hash: hashCode(code),
      last4: code.slice(-4),
    });
    expect(await h.adapter.findGiftCardByHash(hashCode(code))).toMatchObject({ id: card.id, status: 'active' });
    expect(await h.adapter.findGiftCardByHash(hashCode(generateCode()))).toBeNull();
  });

  it('keeps the balance equal to the ledger sum through issue, reload and redeem', async () => {
    const { card } = await issue(10_000);
    await h.adapter.reloadGiftCard(card.id, 2_500, null, NOW);
    await redeem(card.id, 4_000);
    const after = await redeem(card.id, 1);
    expect(after.balanceCents).toBe(8_499);
    expect(ledgerSum(card.id)).toBe(8_499);
    expect((await h.adapter.getGiftCard(card.id))?.balanceCents).toBe(8_499);
    expect(kinds(card.id)).toEqual(['issue', 'reload', 'redeem', 'redeem']);
    expect(await h.adapter.getGiftCard('missing')).toBeNull();
  });

  it('refuses to overdraw and leaves the ledger unchanged', async () => {
    const { card } = await issue(1_000);
    await expect(redeem(card.id, 1_001)).rejects.toBeInstanceOf(ValidationError);
    await expect(redeem(card.id, 0)).rejects.toBeInstanceOf(ValidationError);
    expect(ledgerSum(card.id)).toBe(1_000);
    await expect(redeem('missing', 1)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('cannot overdraw with two concurrent redemptions', async () => {
    const { card } = await issue(10_000);
    const results = await Promise.allSettled([redeem(card.id, 6_000), redeem(card.id, 6_000)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(ledgerSum(card.id)).toBe(4_000);
  });

  it('rolls a redemption back with the surrounding transaction (the checkout path)', async () => {
    const { card } = await issue(5_000);
    const raw = (h.adapter as unknown as { db: Database.Database }).db;
    const sale = raw.transaction(() => {
      h.adapter.redeemGiftCardTx({ cardId: card.id, amountCents: 3_000, orderId: null, actorId: null, nowMs: NOW });
      throw new Error('order failed');
    });
    expect(() => sale()).toThrow('order failed');
    expect(ledgerSum(card.id)).toBe(5_000);
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM outbox_events WHERE event_type = 'gift_card.redeemed'").get()).toEqual({ n: 0 });
  });

  it('links a redemption to its order', async () => {
    const { card } = await issue(5_000);
    const order = await h.adapter.createOrder({ subtotal: 20, total: 20, paymentMethod: 'Gift card' });
    await redeem(card.id, 2_000, String(order.id));
    expect(h.db.prepare("SELECT order_id FROM gift_card_ledger WHERE kind = 'redeem'").get()).toEqual({ order_id: order.id });
  });

  it('voids an unredeemed card for its remaining balance and then refuses everything', async () => {
    const { card } = await issue(7_000);
    await h.adapter.reloadGiftCard(card.id, 500, null, NOW);
    const voided = await h.adapter.voidGiftCard(card.id, null);
    expect(voided).toMatchObject({ status: 'void', balanceCents: 0 });
    expect(h.db.prepare("SELECT amount_cents FROM gift_card_ledger WHERE kind = 'void'").get()).toEqual({ amount_cents: -7_500 });

    await expect(redeem(card.id, 1)).rejects.toBeInstanceOf(ConflictError);
    await expect(h.adapter.reloadGiftCard(card.id, 1, null, NOW)).rejects.toBeInstanceOf(ConflictError);
    await expect(h.adapter.voidGiftCard(card.id, null)).rejects.toBeInstanceOf(ConflictError);
  });

  it('refuses to void once any redemption exists, even a fully spent card', async () => {
    const { card } = await issue(1_000);
    await redeem(card.id, 400);
    await expect(h.adapter.voidGiftCard(card.id, null)).rejects.toThrow('redeemed');
    await redeem(card.id, 600);
    await expect(h.adapter.voidGiftCard(card.id, null)).rejects.toBeInstanceOf(ConflictError);
    expect((await h.adapter.getGiftCard(card.id))?.status).toBe('active');
    await expect(h.adapter.voidGiftCard('missing', null)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('voids a card with no balance without writing a zero row', async () => {
    const { card } = await issue(1_000);
    h.db.prepare("INSERT INTO gift_card_ledger (gift_card_id, kind, amount_cents, created_at) VALUES (?, 'adjust', -1000, 0)").run(card.id);
    await h.adapter.voidGiftCard(card.id, null);
    expect(kinds(card.id)).toEqual(['issue', 'adjust']);
  });

  it('refuses a card past expires_at even before the sweep, and the sweep writes expire rows', async () => {
    const { card } = await issue(3_000, NOW + DAY);
    await expect(redeem(card.id, 100, null, NOW + DAY)).rejects.toThrow('expired');
    await expect(h.adapter.reloadGiftCard(card.id, 100, null, NOW + DAY + 1)).rejects.toBeInstanceOf(ConflictError);
    const fresh = await issue(1_000, NOW + 10 * DAY);
    const never = await issue(1_000, null);

    expect(await h.adapter.expireGiftCards(NOW + DAY)).toBe(1);
    expect(await h.adapter.expireGiftCards(NOW + DAY)).toBe(0);
    expect(await h.adapter.getGiftCard(card.id)).toMatchObject({ status: 'expired', balanceCents: 0 });
    expect(kinds(card.id)).toEqual(['issue', 'expire']);
    expect((await h.adapter.getGiftCard(fresh.card.id))?.status).toBe('active');
    expect((await h.adapter.getGiftCard(never.card.id))?.status).toBe('active');
    await expect(redeem(card.id, 1)).rejects.toThrow('expired');
    await expect(h.adapter.voidGiftCard(card.id, null)).rejects.toBeInstanceOf(ConflictError);
  });

  it('expires a spent card without writing a zero row', async () => {
    const { card } = await issue(1_000, NOW + DAY);
    await redeem(card.id, 1_000);
    await h.adapter.expireGiftCards(NOW + 2 * DAY);
    expect(kinds(card.id)).toEqual(['issue', 'redeem']);
    expect((await h.adapter.getGiftCard(card.id))?.status).toBe('expired');
  });

  it('emits issued, redeemed and voided events without the code', async () => {
    const { code, card } = await issue(2_000);
    await redeem(card.id, 500);
    const other = await issue(100);
    await h.adapter.voidGiftCard(other.card.id, null);
    const events = h.db.prepare('SELECT event_type, payload FROM outbox_events ORDER BY created_at, rowid').all() as { event_type: string; payload: string }[];
    expect(events.map((e) => e.event_type)).toEqual(['gift_card.issued', 'gift_card.redeemed', 'gift_card.issued', 'gift_card.voided']);
    expect(JSON.parse(events[1].payload)).toMatchObject({ id: card.id, amountCents: 500, balanceCents: 1_500, last4: code.slice(-4) });
    expect(JSON.stringify(events)).not.toContain(code);
  });

  it('rejects bad amounts and enforces the schema', async () => {
    const code = generateCode();
    await expect(h.adapter.createGiftCard({ codeHash: hashCode(code), last4: 'ABCD', amountCents: 0, expiresAt: null, actorId: null })).rejects.toBeInstanceOf(ValidationError);
    const { card } = await issue();
    await expect(h.adapter.reloadGiftCard(card.id, -5, null, NOW)).rejects.toBeInstanceOf(ValidationError);
    await expect(h.adapter.createGiftCard({ codeHash: hashCode(code), last4: 'ABCD', amountCents: 5, expiresAt: null, actorId: null }))
      .resolves.toBeTruthy();
    await expect(h.adapter.createGiftCard({ codeHash: hashCode(code), last4: 'ABCD', amountCents: 5, expiresAt: null, actorId: null }))
      .rejects.toBeInstanceOf(DatabaseError);
    // Sign CHECK: a redeem row must be negative; an unknown kind is refused.
    const insert = (kind: string, cents: number) =>
      h.db.prepare('INSERT INTO gift_card_ledger (gift_card_id, kind, amount_cents, created_at) VALUES (?, ?, ?, 0)').run(card.id, kind, cents);
    expect(() => insert('redeem', 5)).toThrow();
    expect(() => insert('issue', -5)).toThrow();
    expect(() => insert('bogus', 5)).toThrow();
    expect(() => h.db.prepare("UPDATE gift_cards SET status = 'bogus' WHERE id = ?").run(card.id)).toThrow();
  });
});
