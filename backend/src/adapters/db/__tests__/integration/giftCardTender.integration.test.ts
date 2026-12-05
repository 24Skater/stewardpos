import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, cleanup, tag, type Harness } from './harness';
import { ConflictError, ValidationError } from '../../../../utils/errors';
import { generateCode, hashCode } from '../../../../services/giftCards';
import { GIFT_CARD_LINE_ID } from '../../giftCardLedger';

/**
 * Gift cards as tender, against a real Postgres: the redemption runs inside createOrder's
 * transaction (card row locked FOR UPDATE, balance re-read), so a shortfall rolls the whole sale
 * back and concurrent checkouts on one card cannot overdraw it. Rows are found by the ids this file
 * created; orders are dated into an unused year so no other suite's rows count in the report checks.
 */
let h: Harness;
const mark = tag();
const cardIds: string[] = [];
const orderIds: string[] = [];
let productId: string;
let variantId: string;
const RANGE = { from: Date.parse('2004-05-01T00:00:00.000Z'), to: Date.parse('2004-05-02T00:00:00.000Z') };

beforeAll(async () => {
  h = await connect();
  const product = await h.adapter.createProduct({
    name: `${mark} Tea`, description: mark, category: `${mark}Drinks`, basePrice: 5, variants: [],
  });
  productId = String(product!.id);
  variantId = String((await h.adapter.createVariant(productId, { sku: `${mark}-T`, stock: 50 }))!.id);
}, 30_000);

afterAll(async () => {
  await h.query('DELETE FROM outbox_events WHERE payload->>\'id\' = ANY($1::text[]) OR payload->>\'id\' = ANY($2::text[])', [cardIds, orderIds]);
  await h.query('DELETE FROM gift_card_ledger WHERE gift_card_id = ANY($1::uuid[])', [cardIds]);
  await h.query('DELETE FROM gift_cards WHERE id = ANY($1::uuid[])', [cardIds]);
  await h.query('DELETE FROM payments WHERE order_id = ANY($1::uuid[])', [orderIds]);
  await h.query('DELETE FROM order_items WHERE order_id = ANY($1::uuid[])', [orderIds]);
  await h.query('DELETE FROM orders WHERE id = ANY($1::uuid[])', [orderIds]);
  await cleanup(h, mark);
  await h.close();
});

async function issue(amountCents: number, expiresAt: number | null = null) {
  const code = generateCode();
  const card = await h.adapter.createGiftCard({
    codeHash: hashCode(code), last4: code.slice(-4), amountCents, expiresAt, actorId: null,
  });
  cardIds.push(card.id);
  return card;
}

/** A $5-per-unit sale of `quantity` tea, paid by `payments`. */
function sale(quantity: number, payments: Array<Record<string, unknown>>, extras: Record<string, unknown> = {}) {
  const total = 5 * quantity;
  return {
    items: [{ productId, variantId, nameSnapshot: `${mark} Tea`, quantity, unitPrice: 5, lineDiscount: 0, lineTotal: total }],
    subtotal: total, discountTotal: 0, taxTotal: 0, total,
    paymentMethod: 'Split', payments, ...extras,
  };
}

const stock = async () => Number((await h.query('SELECT stock FROM product_variants WHERE id = $1', [variantId])).rows[0].stock);
const ledger = async (cardId: string) =>
  (await h.query('SELECT kind, amount_cents, order_id FROM gift_card_ledger WHERE gift_card_id = $1 ORDER BY created_at, id', [cardId])).rows;
const balance = async (cardId: string) => (await h.adapter.getGiftCard(cardId))!.balanceCents;

async function place(input: Record<string, unknown>) {
  const order = await h.adapter.createOrder(input);
  orderIds.push(String(order.id));
  return order;
}

describe('paying with a gift card inside the order transaction', () => {
  it('redeems part of the card, linked to the order, and records the card id as the payment reference', async () => {
    const card = await issue(5_000);
    const order = await place(sale(4, [
      { method: 'gift_card', amount: 12, reference: card.id },
      { method: 'cash', amount: 8 },
    ]));

    expect(await balance(card.id)).toBe(3_800);
    expect(await ledger(card.id)).toEqual([
      { kind: 'issue', amount_cents: '5000', order_id: null },
      { kind: 'redeem', amount_cents: '-1200', order_id: order.id },
    ]);
    const pays = await h.query('SELECT method, amount_cents, reference FROM payments WHERE order_id = $1 ORDER BY method', [order.id]);
    expect(pays.rows.map((p) => [p.method, Number(p.amount_cents), p.reference])).toEqual([
      ['cash', 800, null],
      ['gift_card', 1200, card.id],
    ]);
    expect(order.giftCardsRedeemed).toEqual([{ id: card.id, last4: card.last4, balanceCents: 3_800 }]);
  });

  it('fails the whole order when the balance does not cover it: no order, no stock change, no ledger row', async () => {
    const card = await issue(1_000);
    const email = `${mark}-short@example.com`;
    const before = await stock();

    await expect(
      h.adapter.createOrder(sale(4, [{ method: 'gift_card', amount: 20, reference: card.id }], { customerEmail: email }))
    ).rejects.toBeInstanceOf(ValidationError);

    expect((await h.query('SELECT 1 FROM orders WHERE customer_email = $1', [email])).rows).toHaveLength(0);
    expect(await stock()).toBe(before);
    expect((await ledger(card.id)).map((r) => r.kind)).toEqual(['issue']);
  });

  it('refuses a void or expired card as a 4xx and rolls back', async () => {
    const voided = await issue(1_000);
    await h.adapter.voidGiftCard(voided.id, null);
    const before = await stock();
    await expect(
      h.adapter.createOrder(sale(1, [{ method: 'gift_card', amount: 5, reference: voided.id }]))
    ).rejects.toBeInstanceOf(ConflictError);
    expect(await stock()).toBe(before);
  });

  it('cannot be overdrawn by concurrent checkouts on one card', async () => {
    const card = await issue(1_000);
    const attempts = Array.from({ length: 5 }, () =>
      h.adapter.createOrder(sale(1, [
        { method: 'gift_card', amount: 3, reference: card.id },
        { method: 'cash', amount: 2 },
      ]))
    );
    const results = await Promise.allSettled(attempts);
    for (const r of results) if (r.status === 'fulfilled') orderIds.push(String(r.value.id));

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled).toHaveLength(3);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(ValidationError);
    }
    expect(await balance(card.id)).toBe(100);
    expect((await ledger(card.id)).filter((r) => r.kind === 'redeem')).toHaveLength(3);
  });

  it('lets exactly one of two checkouts spend the last of a card', async () => {
    const card = await issue(500);
    const results = await Promise.allSettled([
      h.adapter.createOrder(sale(1, [{ method: 'gift_card', amount: 5, reference: card.id }])),
      h.adapter.createOrder(sale(1, [{ method: 'gift_card', amount: 5, reference: card.id }])),
    ]);
    for (const r of results) if (r.status === 'fulfilled') orderIds.push(String(r.value.id));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await balance(card.id)).toBe(0);
  });
});

describe('selling a gift card', () => {
  it('issues the card in the order transaction with the order id, outside revenue and stock', async () => {
    const code = generateCode();
    const before = await stock();
    const order = await place({
      items: [
        { productId, variantId, nameSnapshot: `${mark} Tea`, quantity: 1, unitPrice: 5, lineDiscount: 0, lineTotal: 5 },
        {
          productId: GIFT_CARD_LINE_ID, variantId: GIFT_CARD_LINE_ID, nameSnapshot: 'Gift card',
          quantity: 1, unitPrice: 50, lineDiscount: 0, lineTotal: 50, taxCents: 0, taxDetail: [],
        },
      ],
      subtotal: 55, discountTotal: 0, taxTotal: 0, total: 55, giftCardSoldCents: 5_000,
      paymentMethod: 'Cash', payments: [{ method: 'cash', amount: 55 }],
      giftCardsToIssue: [{ codeHash: hashCode(code), last4: code.slice(-4), amountCents: 5_000, expiresAt: null, actorId: null }],
    });

    expect(await stock()).toBe(before - 1);
    expect(order).toMatchObject({ giftCardSoldCents: 5_000 });
    const [issued] = order.giftCardsIssued as Array<{ id: string; last4: string; amountCents: number }>;
    cardIds.push(issued.id);
    expect(issued).toMatchObject({ last4: code.slice(-4), amountCents: 5_000 });
    expect(await ledger(issued.id)).toEqual([{ kind: 'issue', amount_cents: '5000', order_id: order.id }]);

    // The plaintext code is nowhere in what was stored.
    const stored = await h.query('SELECT * FROM gift_cards WHERE id = $1', [issued.id]);
    expect(JSON.stringify([stored.rows, await ledger(issued.id), order])).not.toContain(code);
    const events = await h.query("SELECT payload FROM outbox_events WHERE payload->>'id' = ANY($1::text[])", [[issued.id, String(order.id)]]);
    expect(JSON.stringify(events.rows)).not.toContain(code);

    // Reports: the card is a liability, so net and gross see only the tea, and the card is no product.
    await h.query("UPDATE orders SET created_at = '2004-05-01T12:00:00Z' WHERE id = $1", [order.id]);
    expect(await h.adapter.getSalesTotals(RANGE)).toMatchObject({ orderCount: 1, gross: 5, net: 5 });
    expect((await h.adapter.getTopProducts(RANGE, 10)).map((p) => p.productId)).not.toContain(GIFT_CARD_LINE_ID);
  });

  it('issues no card for a sale that fails', async () => {
    const code = generateCode();
    const email = `${mark}-nostock@example.com`;
    await expect(
      h.adapter.createOrder({
        ...sale(1000, [{ method: 'cash', amount: 5000 }], { customerEmail: email }),
        giftCardsToIssue: [{ codeHash: hashCode(code), last4: code.slice(-4), amountCents: 100, expiresAt: null, actorId: null }],
      })
    ).rejects.toBeInstanceOf(ValidationError);
    expect(await h.adapter.findGiftCardByHash(hashCode(code))).toBeNull();
  });
});

describe('refunding to a gift card', () => {
  it('re-credits what the sale paid by gift card, never more, and refuses a card that is no longer active', async () => {
    const card = await issue(5_000);
    const order = await place(sale(4, [
      { method: 'gift_card', amount: 12, reference: card.id },
      { method: 'cash', amount: 8 },
    ]));

    const first = await h.adapter.refundToGiftCards(String(order.id), 500, null, Date.now());
    expect(first).toEqual([{ cardId: card.id, last4: card.last4, amountCents: 500 }]);
    expect(await balance(card.id)).toBe(4_300);
    const rows = await ledger(card.id);
    expect(rows[rows.length - 1]).toEqual({ kind: 'adjust', amount_cents: '500', order_id: order.id });

    await expect(h.adapter.refundToGiftCards(String(order.id), 800, null, Date.now())).rejects.toBeInstanceOf(ValidationError);
    await h.adapter.refundToGiftCards(String(order.id), 700, null, Date.now());
    expect(await balance(card.id)).toBe(5_000);
    await expect(h.adapter.refundToGiftCards(String(order.id), 1, null, Date.now())).rejects.toBeInstanceOf(ValidationError);

    const cashOnly = await place(sale(1, [{ method: 'cash', amount: 5 }]));
    await expect(h.adapter.refundToGiftCards(String(cashOnly.id), 100, null, Date.now())).rejects.toBeInstanceOf(ValidationError);
  });

  it('will not put value on a void card', async () => {
    const card = await issue(2_000);
    const order = await place(sale(1, [{ method: 'gift_card', amount: 5, reference: card.id }]));
    // Redeemed cards cannot be voided, so expire it instead.
    await h.query("UPDATE gift_cards SET status = 'expired' WHERE id = $1", [card.id]);
    await expect(h.adapter.refundToGiftCards(String(order.id), 100, null, Date.now())).rejects.toBeInstanceOf(ConflictError);
    expect((await ledger(card.id)).filter((r) => r.kind === 'adjust')).toHaveLength(0);
  });
});
