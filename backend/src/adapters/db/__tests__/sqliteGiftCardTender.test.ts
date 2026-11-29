import { expect, it } from 'vitest';
import { describeSqlite, seedProduct, useFreshSqlite } from './sqliteHarness';
import { ConflictError, ValidationError } from '../../../utils/errors';
import { generateCode, hashCode } from '../../../services/giftCards';
import { GIFT_CARD_LINE_ID } from '../giftCardLedger';

const RANGE = { from: 0, to: Date.now() + 60_000 };

describeSqlite('gift card tender on SQLite', () => {
  const h = useFreshSqlite();

  async function issue(amountCents: number) {
    const code = generateCode();
    const card = await h.adapter.createGiftCard({
      codeHash: hashCode(code), last4: code.slice(-4), amountCents, expiresAt: null, actorId: null,
    });
    return { code, card };
  }

  const ledger = (cardId: string) =>
    h.db.prepare('SELECT kind, amount_cents, order_id FROM gift_card_ledger WHERE gift_card_id = ? ORDER BY rowid').all(cardId);

  async function stockOf(variantId: string) {
    return (h.db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(variantId) as { stock: number }).stock;
  }

  function sale(productId: string, variantId: string, quantity: number, payments: Array<Record<string, unknown>>) {
    const total = 5 * quantity;
    return {
      items: [{ productId, variantId, nameSnapshot: 'Widget', quantity, unitPrice: 5, lineDiscount: 0, lineTotal: total }],
      subtotal: total, discountTotal: 0, taxTotal: 0, total, paymentMethod: 'Split', payments,
    };
  }

  it('redeems part of a card inside the order, linked to it, with the card id as the payment reference', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);
    const { card } = await issue(5_000);

    const order = await h.adapter.createOrder(sale(productId, variantId, 4, [
      { method: 'gift_card', amount: 12, reference: card.id },
      { method: 'cash', amount: 8 },
    ]));

    expect((await h.adapter.getGiftCard(card.id))?.balanceCents).toBe(3_800);
    expect(ledger(card.id)).toEqual([
      { kind: 'issue', amount_cents: 5_000, order_id: null },
      { kind: 'redeem', amount_cents: -1_200, order_id: order.id },
    ]);
    const read = await h.adapter.getOrderById(String(order.id));
    expect(read.payments.map((p: Record<string, unknown>) => [p.method, p.amount, p.reference])).toEqual([
      ['gift_card', 12, card.id],
      ['cash', 8, null],
    ]);
    expect(order.giftCardsRedeemed).toEqual([{ id: card.id, last4: card.last4, balanceCents: 3_800 }]);
  });

  it('fails the whole order when the balance does not cover it: no order, stock intact, no ledger row', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);
    const { card } = await issue(1_000);

    await expect(
      h.adapter.createOrder(sale(productId, variantId, 4, [{ method: 'gift_card', amount: 20, reference: card.id }]))
    ).rejects.toBeInstanceOf(ValidationError);

    expect(await h.adapter.getAllOrders()).toEqual([]);
    expect(await stockOf(variantId)).toBe(10);
    expect(ledger(card.id).map((r) => (r as { kind: string }).kind)).toEqual(['issue']);
  });

  it('refuses a void card as a 4xx and rolls back', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);
    const { card } = await issue(1_000);
    await h.adapter.voidGiftCard(card.id, null);
    await expect(
      h.adapter.createOrder(sale(productId, variantId, 1, [{ method: 'gift_card', amount: 5, reference: card.id }]))
    ).rejects.toBeInstanceOf(ConflictError);
    expect(await stockOf(variantId)).toBe(10);
  });

  it('issues a sold card in the order with the order id, keeps it out of net sales and stock, and stores no code', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);
    const code = generateCode();
    const order = await h.adapter.createOrder({
      items: [
        { productId, variantId, nameSnapshot: 'Widget', quantity: 1, unitPrice: 5, lineDiscount: 0, lineTotal: 5 },
        {
          productId: GIFT_CARD_LINE_ID, variantId: GIFT_CARD_LINE_ID, nameSnapshot: 'Gift card',
          quantity: 1, unitPrice: 50, lineDiscount: 0, lineTotal: 50, taxCents: 0, taxDetail: [],
        },
      ],
      subtotal: 55, discountTotal: 0, taxTotal: 0, total: 55, giftCardSoldCents: 5_000,
      paymentMethod: 'Cash', payments: [{ method: 'cash', amount: 55 }],
      giftCardsToIssue: [{ codeHash: hashCode(code), last4: code.slice(-4), amountCents: 5_000, expiresAt: null, actorId: null }],
    });

    expect(await stockOf(variantId)).toBe(9);
    expect(order).toMatchObject({ giftCardSoldCents: 5_000 });
    const [issued] = order.giftCardsIssued as Array<{ id: string }>;
    expect(ledger(issued.id)).toEqual([{ kind: 'issue', amount_cents: 5_000, order_id: order.id }]);
    const rows = [
      ...h.db.prepare('SELECT * FROM gift_cards').all(),
      ...h.db.prepare('SELECT * FROM gift_card_ledger').all(),
      ...h.db.prepare('SELECT payload FROM outbox_events').all(),
      ...h.db.prepare('SELECT * FROM orders').all(),
    ];
    expect(JSON.stringify(rows)).not.toContain(code);

    expect(await h.adapter.getSalesTotals(RANGE)).toMatchObject({ orderCount: 1, gross: 5, net: 5 });
    expect((await h.adapter.getTopProducts(RANGE, 10)).map((p) => p.productId)).toEqual([productId]);
  });

  it('re-credits what a sale paid by gift card, never more, and not onto a card that has expired', async () => {
    const { productId, variantId } = await seedProduct(h.adapter, 'Widget', 10);
    const { card } = await issue(5_000);
    const order = await h.adapter.createOrder(sale(productId, variantId, 4, [
      { method: 'gift_card', amount: 12, reference: card.id },
      { method: 'cash', amount: 8 },
    ]));

    expect(await h.adapter.refundToGiftCards(String(order.id), 500, null, Date.now())).toEqual([
      { cardId: card.id, last4: card.last4, amountCents: 500 },
    ]);
    expect((await h.adapter.getGiftCard(card.id))?.balanceCents).toBe(4_300);
    await expect(h.adapter.refundToGiftCards(String(order.id), 800, null, Date.now())).rejects.toBeInstanceOf(ValidationError);
    await h.adapter.refundToGiftCards(String(order.id), 700, null, Date.now());
    expect((await h.adapter.getGiftCard(card.id))?.balanceCents).toBe(5_000);

    const cashOnly = await h.adapter.createOrder(sale(productId, variantId, 1, [{ method: 'cash', amount: 5 }]));
    await expect(h.adapter.refundToGiftCards(String(cashOnly.id), 100, null, Date.now())).rejects.toBeInstanceOf(ValidationError);

    const second = await h.adapter.createOrder(sale(productId, variantId, 1, [{ method: 'gift_card', amount: 5, reference: card.id }]));
    h.db.prepare("UPDATE gift_cards SET status = 'expired' WHERE id = ?").run(card.id);
    await expect(h.adapter.refundToGiftCards(String(second.id), 100, null, Date.now())).rejects.toBeInstanceOf(ConflictError);
  });
});
