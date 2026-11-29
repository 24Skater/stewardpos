import { expect, it } from 'vitest';
import { describeSqlite, useFreshSqlite } from './sqliteHarness';
import { generateCode, hashCode } from '../../../services/giftCards';

describeSqlite('gift card liability, list and history on SQLite', () => {
  const h = useFreshSqlite();

  async function issue(amountCents: number) {
    const code = generateCode();
    return h.adapter.createGiftCard({ codeHash: hashCode(code), last4: code.slice(-4), amountCents, expiresAt: null, actorId: null });
  }

  /** Re-dates every ledger row of a card so a range can be chosen exactly. */
  const redate = (cardId: string, kind: string, at: number) =>
    h.db.prepare('UPDATE gift_card_ledger SET created_at = ? WHERE gift_card_id = ? AND kind = ?').run(at, cardId, kind);
  const row = (cardId: string, kind: string, amount: number, at: number) =>
    h.db
      .prepare('INSERT INTO gift_card_ledger (id, gift_card_id, kind, amount_cents, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(`${kind}-${at}-${cardId}`, cardId, kind, amount, at);

  it('sums outstanding up to the range end and each kind within the range', async () => {
    const a = await issue(10_000);
    const b = await issue(5_000);
    redate(a.id, 'issue', 100);
    redate(b.id, 'issue', 500);
    row(a.id, 'redeem', -2_500, 600);
    row(a.id, 'reload', 1_000, 700);
    row(b.id, 'void', -5_000, 800);
    row(a.id, 'adjust', 300, 900);
    row(a.id, 'expire', -200, 5_000);

    // Range 400..1000: a's issue (100) is before it, so it counts toward outstanding only.
    expect(await h.adapter.getGiftCardLiability({ from: 400, to: 1_000 })).toEqual({
      outstandingCents: 10_000 + 5_000 - 2_500 + 1_000 - 5_000 + 300,
      issuedCents: 5_000,
      reloadedCents: 1_000,
      redeemedCents: 2_500,
      voidedCents: 5_000,
      expiredCents: 0,
      adjustedCents: 300,
    });
    // Later end picks up the expiry in both views.
    const later = await h.adapter.getGiftCardLiability({ from: 0, to: 10_000 });
    expect(later.expiredCents).toBe(200);
    expect(later.outstandingCents).toBe(8_800 - 200); // 8_800 at the earlier end, less the expiry
    expect(await h.adapter.getGiftCardLiability({ from: 0, to: 50 })).toMatchObject({ outstandingCents: 0, issuedCents: 0 });
  });

  it('lists cards newest first with balances and pages, without any code or hash', async () => {
    const a = await issue(1_000);
    const b = await issue(2_000);
    h.db.prepare('UPDATE gift_cards SET created_at = 1 WHERE id = ?').run(a.id);
    h.db.prepare('UPDATE gift_cards SET created_at = 2 WHERE id = ?').run(b.id);

    const page = await h.adapter.listGiftCards(1, 0);
    expect(page.total).toBe(2);
    expect(page.cards.map((c) => [c.id, c.balanceCents])).toEqual([[b.id, 2_000]]);
    expect(Object.keys(page.cards[0]).sort()).toEqual(['balanceCents', 'createdAt', 'expiresAt', 'id', 'last4', 'status']);
    expect((await h.adapter.listGiftCards(1, 1)).cards[0].id).toBe(a.id);
  });

  it('reads a card history newest first', async () => {
    const a = await issue(1_000);
    redate(a.id, 'issue', 10);
    row(a.id, 'reload', 500, 20);
    expect((await h.adapter.getGiftCardHistory(a.id)).map((e) => [e.kind, e.amountCents, e.orderId])).toEqual([
      ['reload', 500, null],
      ['issue', 1_000, null],
    ]);
    expect(await h.adapter.getGiftCardHistory('missing')).toEqual([]);
  });
});
