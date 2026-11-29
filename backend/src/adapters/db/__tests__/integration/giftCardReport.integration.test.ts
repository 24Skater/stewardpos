import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, type Harness } from './harness';
import { generateCode, hashCode } from '../../../../services/giftCards';

/**
 * Liability report, list and history against a real Postgres. The ledger is shared with other
 * suites, whose rows are dated now, so this file re-dates its own rows into 2005 and queries a
 * 2005 range: only its own rows can fall inside it. Rows are found by the card ids created here.
 */
let h: Harness;
const cardIds: string[] = [];
const at = (day: number) => `2005-03-${String(day).padStart(2, '0')}T12:00:00.000Z`;
const ms = (day: number) => Date.parse(at(day));

beforeAll(async () => {
  h = await connect();
}, 30_000);

afterAll(async () => {
  await h.query('DELETE FROM outbox_events WHERE payload->>\'id\' = ANY($1::text[])', [cardIds]);
  await h.query('DELETE FROM gift_card_ledger WHERE gift_card_id = ANY($1::uuid[])', [cardIds]);
  await h.query('DELETE FROM gift_cards WHERE id = ANY($1::uuid[])', [cardIds]);
  await h.close();
});

async function issue(amountCents: number) {
  const code = generateCode();
  const card = await h.adapter.createGiftCard({
    codeHash: hashCode(code), last4: code.slice(-4), amountCents, expiresAt: null, actorId: null,
  });
  cardIds.push(card.id);
  return card;
}

const addRow = (cardId: string, kind: string, amount: number, day: number) =>
  h.query(
    'INSERT INTO gift_card_ledger (gift_card_id, kind, amount_cents, created_at) VALUES ($1, $2, $3, $4)',
    [cardId, kind, amount, at(day)]
  );

describe('gift card liability and lists on Postgres', () => {
  it('sums outstanding to the range end and each kind inside the range', async () => {
    const a = await issue(10_000);
    const b = await issue(5_000);
    await h.query("UPDATE gift_card_ledger SET created_at = $2 WHERE gift_card_id = $1 AND kind = 'issue'", [a.id, at(1)]);
    await h.query("UPDATE gift_card_ledger SET created_at = $2 WHERE gift_card_id = $1 AND kind = 'issue'", [b.id, at(5)]);
    await addRow(a.id, 'redeem', -2_500, 6);
    await addRow(a.id, 'reload', 1_000, 7);
    await addRow(b.id, 'void', -5_000, 8);
    await addRow(a.id, 'adjust', 300, 9);
    await addRow(a.id, 'expire', -200, 20);

    expect(await h.adapter.getGiftCardLiability({ from: ms(4), to: ms(10) })).toEqual({
      outstandingCents: 10_000 + 5_000 - 2_500 + 1_000 - 5_000 + 300,
      issuedCents: 5_000,
      reloadedCents: 1_000,
      redeemedCents: 2_500,
      voidedCents: 5_000,
      expiredCents: 0,
      adjustedCents: 300,
    });
    const later = await h.adapter.getGiftCardLiability({ from: ms(1), to: ms(25) });
    expect(later).toMatchObject({ expiredCents: 200, outstandingCents: 8_800 - 200 }); // 8_800 at the earlier end, less the expiry
  });

  it('lists with a total and reads history newest first, with no code or hash', async () => {
    const card = await issue(700);
    await addRow(card.id, 'reload', 100, 3);
    const page = await h.adapter.listGiftCards(200, 0);
    expect(page.total).toBeGreaterThanOrEqual(1);
    const mine = page.cards.find((c) => c.id === card.id);
    expect(mine).toMatchObject({ last4: card.last4, balanceCents: 800, status: 'active' });
    expect(Object.keys(mine!)).not.toContain('codeHash');

    const entries = await h.adapter.getGiftCardHistory(card.id);
    expect(entries.map((e) => e.kind)).toEqual(['issue', 'reload']);
    expect(entries[1].createdAt).toBe(ms(3));
  });
});
