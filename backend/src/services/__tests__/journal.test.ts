import { describe, it, expect, vi, beforeEach } from 'vitest';
import { describeSqlite, useFreshSqlite } from '../../adapters/db/__tests__/sqliteHarness';

/**
 * The journal against a real migrated SQLite database: a fixture day with cash, card, gift card sold and
 * redeemed, a tip, tax at two rates, a discount, a refund and an invoice payment must balance, an
 * unmapped source is reported, and a sale at 23:30 local belongs to its local day.
 */
const state = vi.hoisted(() => ({ adapter: null as unknown }));
vi.mock('../database', () => ({ default: { getAdapter: () => state.adapter } }));

const { buildDailySummary, buildJournal, journalToCsv, mergeUnmapped } = await import('../journal');
const { OffAccounting } = await import('../../accounting/OffAccounting');

const at = (iso: string): number => Date.parse(iso);

describeSqlite('journal', () => {
  const h = useFreshSqlite();
  let seq = 0;
  const id = (): string => `id-${++seq}`;

  beforeEach(() => {
    seq = 0;
    state.adapter = h.adapter;
    const zone = h.db.prepare("UPDATE settings SET timezone = 'America/New_York' WHERE id = 1").run();
    if (zone.changes === 0) h.db.prepare("INSERT INTO settings (id, timezone) VALUES (1, 'America/New_York')").run();
    for (const c of ['Apparel', 'Books']) {
      h.db.prepare('INSERT INTO products (id, name, category, base_price_cents) VALUES (?, ?, ?, 0)').run(`p-${c}`, c, c);
    }
  });

  interface SaleOpts {
    when: string;
    lines: Array<[string, number]>;
    discount?: number;
    tax?: Array<[string, number]>;
    tip?: number;
    giftSold?: number;
    donation?: number;
    pay: Array<[string, number]>;
    /** Overrides the computed total, to build an inconsistent order. */
    total?: number;
  }

  function sale(o: SaleOpts): string {
    const orderId = id();
    const lineSum = o.lines.reduce((s, [, c]) => s + c, 0);
    const subtotal = lineSum + (o.giftSold ?? 0) + (o.donation ?? 0);
    const tax = (o.tax ?? []).reduce((s, [, c]) => s + c, 0);
    const total = o.total ?? subtotal - (o.discount ?? 0) + tax + (o.tip ?? 0);
    h.db
      .prepare(
        `INSERT INTO orders (id, subtotal_cents, discount_total_cents, tax_total_cents, total_cents, payment_method, tip_cents, gift_card_sold_cents, donation_cents, created_at)
         VALUES (?, ?, ?, ?, ?, 'x', ?, ?, ?, ?)`
      )
      .run(orderId, subtotal, o.discount ?? 0, tax, total, o.tip ?? 0, o.giftSold ?? 0, o.donation ?? 0, at(o.when));
    for (const [category, cents] of o.lines) {
      h.db
        .prepare('INSERT INTO order_items (id, order_id, product_id, variant_id, name_snapshot, quantity, unit_price_cents, line_total_cents) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
        .run(id(), orderId, `p-${category}`, 'v', category, cents, cents);
    }
    if (o.giftSold) {
      h.db
        .prepare("INSERT INTO order_items (id, order_id, product_id, variant_id, name_snapshot, quantity, unit_price_cents, line_total_cents) VALUES (?, ?, '00000000-0000-0000-0000-0000000000c1', 'g', 'Gift card', 1, ?, ?)")
        .run(id(), orderId, o.giftSold, o.giftSold);
    }
    if (o.donation) {
      h.db
        .prepare("INSERT INTO order_items (id, order_id, product_id, variant_id, name_snapshot, quantity, unit_price_cents, line_total_cents) VALUES (?, ?, '00000000-0000-0000-0000-0000000000d1', 'd', 'Donation', 1, ?, ?)")
        .run(`${orderId}-don`, orderId, o.donation, o.donation);
    }
    for (const [name, cents] of o.tax ?? []) {
      h.db.prepare('INSERT INTO order_tax_lines (id, order_id, name, rate_bps, taxable_cents, tax_cents) VALUES (?, ?, ?, 0, 0, ?)').run(id(), orderId, name, cents);
    }
    for (const [method, cents] of o.pay) {
      h.db.prepare('INSERT INTO payments (id, order_id, method, amount_cents, created_at) VALUES (?, ?, ?, ?, ?)').run(id(), orderId, method, cents, at(o.when));
    }
    return orderId;
  }

  function refund(orderId: string, when: string, subtotal: number, tax: Array<[string, number]>, method: string): string {
    const returnId = id();
    const taxTotal = tax.reduce((s, [, c]) => s + c, 0);
    h.db
      .prepare(
        `INSERT INTO returns (id, original_order_id, return_number, status, subtotal_cents, tax_total_cents, total_cents, refund_method, created_at)
         VALUES (?, ?, ?, 'completed', ?, ?, ?, ?, ?)`
      )
      .run(returnId, orderId, `R-${returnId}`, subtotal, taxTotal, subtotal + taxTotal, method, at(when));
    for (const [name, cents] of tax) {
      h.db
        .prepare('INSERT INTO order_tax_lines (id, order_id, return_id, name, rate_bps, taxable_cents, tax_cents) VALUES (?, ?, ?, ?, 0, 0, ?)')
        .run(id(), orderId, returnId, name, -cents);
    }
    return returnId;
  }

  async function invoicePayment(when: string, cents: number): Promise<void> {
    const { invoice } = await h.adapter.createInvoice({
      status: 'sent', issueDate: '2026-01-01', dueDate: '2026-02-01', notes: null, actorId: null, nowMs: at(when),
      source: { kind: 'lines', customerId: null, subtotalCents: cents, taxCents: 0, totalCents: cents, lines: [{ description: 'Work', quantity: 1, unitPriceCents: cents, lineTotalCents: cents }] },
    });
    await h.adapter.recordInvoicePayment({ invoiceId: invoice.id, method: 'cash', amountCents: cents, reference: null, registerId: null, drawerSessionId: null, actorId: null, nowMs: at(when) });
  }

  async function fixtureDay(): Promise<void> {
    const o1 = sale({ when: '2026-01-15T15:00:00Z', lines: [['Apparel', 3000], ['Books', 2000]], discount: 500, tax: [['State', 180], ['City', 45]], tip: 300, pay: [['cash', 2025], ['card', 3000]] });
    sale({ when: '2026-01-15T16:00:00Z', lines: [['Apparel', 1000]], giftSold: 2500, tax: [['State', 40]], pay: [['card', 3540]] });
    sale({ when: '2026-01-15T17:00:00Z', lines: [['Books', 1000]], tax: [['State', 40]], pay: [['gift_card', 1040]] });
    refund(o1, '2026-01-15T18:00:00Z', 2000, [['State', 80], ['City', 20]], 'card');
    await invoicePayment('2026-01-15T19:00:00Z', 1200);
    // 23:30 on the 15th in New York is already the 16th in UTC.
    sale({ when: '2026-01-16T04:30:00Z', lines: [['Apparel', 500]], pay: [['cash', 500]] });
  }

  const line = (day: Awaited<ReturnType<typeof buildDailySummary>>, kind: string, sourceId: string | null) =>
    day.lines.find((l) => l.sourceKind === kind && l.sourceId === sourceId);

  it('balances a fixture day and nets each source', async () => {
    await fixtureDay();
    const day = await buildDailySummary('2026-01-15');

    expect(day.debitCents).toBe(day.creditCents);
    expect(day.debitCents).toBe(11_705);
    expect(line(day, 'tender', 'cash')).toMatchObject({ side: 'debit', cents: 3725 });
    expect(line(day, 'tender', 'card')).toMatchObject({ side: 'debit', cents: 4440 });
    expect(line(day, 'tender', 'gift_card')).toMatchObject({ side: 'debit', cents: 1040 });
    expect(line(day, 'revenue', 'Apparel')).toMatchObject({ side: 'credit', cents: 4500 });
    expect(line(day, 'revenue', 'Books')).toMatchObject({ side: 'credit', cents: 3000 });
    expect(line(day, 'tax', 'State')).toMatchObject({ side: 'credit', cents: 180 });
    expect(line(day, 'tax', 'City')).toMatchObject({ side: 'credit', cents: 25 });
    expect(line(day, 'tip', null)).toMatchObject({ side: 'credit', cents: 300 });
    expect(line(day, 'gift_card_sold', null)).toMatchObject({ side: 'credit', cents: 2500 });
    expect(line(day, 'discount', null)).toMatchObject({ side: 'debit', cents: 500 });
    expect(line(day, 'refund', null)).toMatchObject({ side: 'debit', cents: 2000 });
    expect(line(day, 'invoice_payment', null)).toMatchObject({ side: 'credit', cents: 1200 });
  });

  it('puts a sale at 23:30 local on its local day', async () => {
    await fixtureDay();
    sale({ when: '2026-01-16T05:30:00Z', lines: [['Books', 200]], pay: [['cash', 200]] });

    const days = await buildJournal('2026-01-15', '2026-01-16');
    expect(days.map((d) => d.date)).toEqual(['2026-01-15', '2026-01-16']);
    expect(line(days[0], 'tender', 'cash')?.cents).toBe(3725);
    expect(line(days[1], 'tender', 'cash')?.cents).toBe(200);
    expect(line(days[1], 'revenue', 'Apparel')).toBeUndefined();
  });

  it('reports unmapped sources and uses the kind default for the rest', async () => {
    await fixtureDay();
    let day = await buildDailySummary('2026-01-15');
    expect(day.unmapped).toHaveLength(day.lines.length);

    await h.adapter.setAccountMapping('tender', null, '1000 Cash and banks');
    await h.adapter.setAccountMapping('tender', 'gift_card', '2300 Gift card liability');
    await h.adapter.setAccountMapping('revenue', 'Apparel', '4000 Apparel');
    day = await buildDailySummary('2026-01-15');

    expect(line(day, 'tender', 'cash')?.accountRef).toBe('1000 Cash and banks');
    expect(line(day, 'tender', 'gift_card')?.accountRef).toBe('2300 Gift card liability');
    expect(line(day, 'revenue', 'Apparel')?.accountRef).toBe('4000 Apparel');
    expect(day.unmapped.some((u) => u.sourceKind === 'revenue' && u.sourceId === 'Books')).toBe(true);
    expect(day.unmapped.some((u) => u.sourceKind === 'tender')).toBe(false);

    const csv = journalToCsv([day]);
    expect(csv).toContain('2026-01-15,UNMAPPED,Sales: Books,,30.00');
    expect(csv).toContain('2026-01-15,4000 Apparel,Sales: Apparel,,45.00');
    expect(mergeUnmapped([day, day])[0].cents).toBe(day.unmapped[0].cents * 2);
  });

  it('refuses a day that does not balance', async () => {
    sale({ when: '2026-01-15T15:00:00Z', lines: [['Books', 1000]], total: 1000, pay: [['cash', 900]] });
    await expect(buildDailySummary('2026-01-15')).rejects.toThrow(/does not balance/);
  });

  it('falls back to the order payment method when a sale has no payment rows', async () => {
    const orderId = sale({ when: '2026-01-15T15:00:00Z', lines: [['Books', 1000]], pay: [] });
    h.db.prepare("UPDATE orders SET payment_method = 'Cash' WHERE id = ?").run(orderId);
    const day = await buildDailySummary('2026-01-15');
    expect(line(day, 'tender', 'cash')?.cents).toBe(1000);
  });

  it('puts an unknown tender under other and reverses tax already inside prices', async () => {
    // An inclusive sale: the 100 of tax sits inside the 1000 price, so the customer pays 1000.
    sale({ when: '2026-01-15T15:00:00Z', lines: [['Books', 1000]], tax: [['State', 100]], total: 1000, pay: [['venmo', 1000]] });
    const day = await buildDailySummary('2026-01-15');
    expect(line(day, 'tender', 'other')?.cents).toBe(1000);
    expect(line(day, 'tax_included', null)).toMatchObject({ side: 'debit', cents: 100 });
  });

  describe('custom payment types', () => {
    async function customSale(typeName: string, cents: number, when: string): Promise<{ typeId: string; orderId: string }> {
      const typeId = (await h.adapter.listTenderTypes()).find((t) => t.name === typeName)?.id
        ?? (await h.adapter.createTenderType({ name: typeName, enabled: true, referenceMode: 'none', referenceLabel: null })).id;
      const orderId = sale({ when, lines: [['Books', cents]], pay: [] });
      h.db
        .prepare("INSERT INTO payments (id, order_id, method, amount_cents, created_at, tender_type_id, tender_name) VALUES (?, ?, 'custom', ?, ?, ?, ?)")
        .run(id(), orderId, cents, at(when), typeId, typeName);
      return { typeId, orderId };
    }

    it('posts each type as its own source, labelled with its name, and balances', async () => {
      const venmo = await customSale('Venmo', 1000, '2026-01-15T15:00:00Z');
      const cashApp = await customSale('Cash App', 400, '2026-01-15T16:00:00Z');
      const day = await buildDailySummary('2026-01-15');

      expect(line(day, 'tender', `custom:${venmo.typeId}`)).toMatchObject({ side: 'debit', cents: 1000, label: 'Tender: Venmo' });
      expect(line(day, 'tender', `custom:${cashApp.typeId}`)).toMatchObject({ cents: 400, label: 'Tender: Cash App' });
      expect(day.debitCents).toBe(day.creditCents);
      expect(journalToCsv([day])).toContain('Tender: Venmo');
    });

    it('maps to the account other maps to until the type has its own', async () => {
      const venmo = await customSale('Venmo', 1000, '2026-01-15T15:00:00Z');
      await h.adapter.setAccountMapping('tender', 'other', '1900 Other receipts');
      await h.adapter.setAccountMapping('tender', null, '1000 Default');
      expect(line(await buildDailySummary('2026-01-15'), 'tender', `custom:${venmo.typeId}`)?.accountRef).toBe('1900 Other receipts');

      await h.adapter.setAccountMapping('tender', `custom:${venmo.typeId}`, '1110 Venmo clearing');
      expect(line(await buildDailySummary('2026-01-15'), 'tender', `custom:${venmo.typeId}`)?.accountRef).toBe('1110 Venmo clearing');
    });

    it('falls back to the kind default when other has no mapping', async () => {
      const venmo = await customSale('Venmo', 1000, '2026-01-15T15:00:00Z');
      await h.adapter.setAccountMapping('tender', null, '1000 Default');
      expect(line(await buildDailySummary('2026-01-15'), 'tender', `custom:${venmo.typeId}`)?.accountRef).toBe('1000 Default');
    });

    it('sends a refund to the original payment back to the same type, and keeps the label after a rename', async () => {
      const venmo = await customSale('Venmo', 1000, '2026-01-15T15:00:00Z');
      refund(venmo.orderId, '2026-01-15T18:00:00Z', 400, [], 'original_payment');
      await h.adapter.updateTenderType(venmo.typeId, { name: 'Venmo Business', enabled: false });
      const day = await buildDailySummary('2026-01-15');

      expect(line(day, 'tender', `custom:${venmo.typeId}`)).toMatchObject({ side: 'debit', cents: 600, label: 'Tender: Venmo Business' });
      expect(day.debitCents).toBe(day.creditCents);
    });

    it('posts an invoice payment taken in a type to that type, mapped like a sale, and labels legacy zelle', async () => {
      const venmo = await h.adapter.createTenderType({ name: 'Venmo', enabled: true, referenceMode: 'none', referenceLabel: null });
      const { invoice } = await h.adapter.createInvoice({
        status: 'sent', issueDate: '2026-01-01', dueDate: '2026-02-01', notes: null, actorId: null, nowMs: at('2026-01-15T15:00:00Z'),
        source: { kind: 'lines', customerId: null, subtotalCents: 900, taxCents: 0, totalCents: 900, lines: [{ description: 'Work', quantity: 1, unitPriceCents: 900, lineTotalCents: 900 }] },
      });
      const base = { invoiceId: invoice.id, registerId: null, drawerSessionId: null, actorId: null, nowMs: at('2026-01-15T16:00:00Z'), reference: null };
      await h.adapter.recordInvoicePayment({ ...base, method: 'custom', amountCents: 600, tenderTypeId: venmo.id, tenderName: 'Venmo' });
      await h.adapter.recordInvoicePayment({ ...base, method: 'zelle', amountCents: 300 });
      await h.adapter.setAccountMapping('tender', `custom:${venmo.id}`, '1110 Venmo clearing');
      const day = await buildDailySummary('2026-01-15');

      expect(line(day, 'tender', `custom:${venmo.id}`)).toMatchObject({ side: 'debit', cents: 600, label: 'Tender: Venmo', accountRef: '1110 Venmo clearing' });
      expect(line(day, 'tender', 'zelle')).toMatchObject({ cents: 300, label: 'Tender: Zelle' });
      expect(day.debitCents).toBe(day.creditCents);
    });

    it('names a type it cannot find rather than showing its id', async () => {
      const orderId = sale({ when: '2026-01-15T15:00:00Z', lines: [['Books', 100]], pay: [] });
      h.db.prepare("INSERT INTO payments (id, order_id, method, amount_cents, created_at) VALUES (?, ?, 'custom', 100, ?)").run(id(), orderId, at('2026-01-15T15:00:00Z'));
      expect(line(await buildDailySummary('2026-01-15'), 'tender', 'custom:')?.label).toBe('Tender: custom payment type');
    });
  });

  it('leaves out unpaid and cancelled pickup orders, which took no money', async () => {
    const unpaid = sale({ when: '2026-01-15T15:00:00Z', lines: [['Books', 1000]], pay: [] });
    const cancelled = sale({ when: '2026-01-15T15:30:00Z', lines: [['Books', 700]], pay: [['card', 700]] });
    h.db.prepare('UPDATE orders SET paid = 0 WHERE id = ?').run(unpaid);
    h.db.prepare("UPDATE orders SET fulfillment_status = 'CANCELED' WHERE id = ?").run(cancelled);
    sale({ when: '2026-01-15T16:00:00Z', lines: [['Books', 500]], pay: [['cash', 500]] });

    const day = await buildDailySummary('2026-01-15');
    expect(line(day, 'revenue', 'Books')?.cents).toBe(500);
    expect(day.debitCents).toBe(500);
  });

  it('books a donation-only sale as tender debit and donation credit, balanced', async () => {
    sale({ when: '2026-01-16T15:00:00Z', lines: [], donation: 500, pay: [['cash', 500]] });
    const day = await buildDailySummary('2026-01-16');

    expect(line(day, 'donation', null)).toMatchObject({ side: 'credit', cents: 500 });
    expect(line(day, 'tender', 'cash')).toMatchObject({ side: 'debit', cents: 500 });
    expect(day.lines).toHaveLength(2);
    expect(day.debitCents).toBe(day.creditCents);
  });

  it('books a donation to its own source, unmapped by default, and reverses it on a refund', async () => {
    const o = sale({ when: '2026-01-15T15:00:00Z', lines: [['Books', 1000]], donation: 500, tax: [['State', 40]], pay: [['cash', 1540]] });
    const day = await buildDailySummary('2026-01-15');

    expect(line(day, 'donation', null)).toMatchObject({ side: 'credit', cents: 500, label: 'Donations', accountRef: null });
    expect(line(day, 'revenue', 'Books')).toMatchObject({ cents: 1000 });
    expect(day.debitCents).toBe(day.creditCents);
    expect(mergeUnmapped([day]).map((u) => u.sourceKind)).toContain('donation');

    await h.adapter.setAccountMapping('donation', null, '4100');
    expect(line(await buildDailySummary('2026-01-15'), 'donation', null)?.accountRef).toBe('4100');

    // Refund the donation alone: it comes off the donation source, not off sales refunds.
    const returnId = refund(o, '2026-01-15T18:00:00Z', 500, [], 'cash');
    h.db
      .prepare("INSERT INTO return_items (id, return_id, original_order_item_id, product_id, variant_id, name_snapshot, original_quantity, return_quantity, unit_price_cents, line_total_cents) VALUES (?, ?, ?, '00000000-0000-0000-0000-0000000000d1', 'd', 'Donation', 1, 1, 500, 500)")
      .run(id(), returnId, `${o}-don`);
    const after = await buildDailySummary('2026-01-15');
    expect(after.debitCents).toBe(after.creditCents);
    expect(line(after, 'donation', null)).toBeUndefined(); // 500 in, 500 back: nets to nothing
    expect(line(after, 'refund', null)).toBeUndefined();
    expect(line(after, 'tender', 'cash')).toMatchObject({ side: 'debit', cents: 1040 });
  });

  it('returns an empty balanced summary for a quiet day', async () => {
    expect(await buildDailySummary('2026-01-20')).toEqual({ date: '2026-01-20', lines: [], debitCents: 0, creditCents: 0, unmapped: [] });
  });

  it('validates the range', async () => {
    await expect(buildJournal('2026-01-02', '2026-01-01')).rejects.toThrow(/before/);
    await expect(buildJournal('2026-02-30', '2026-03-01')).rejects.toThrow(/real dates/);
    await expect(buildJournal('2025-01-01', '2026-01-02')).rejects.toThrow(/366/);
    await expect(buildJournal('2025-01-01', '2026-01-01')).resolves.toEqual([]);
  });

  it('keeps one default mapping per kind and records one sync per provider and day', async () => {
    await h.adapter.setAccountMapping('tip', null, 'A');
    const again = await h.adapter.setAccountMapping('tip', null, 'B');
    expect((await h.adapter.listAccountMappings()).filter((m) => m.sourceKind === 'tip')).toEqual([again]);
    expect(again.accountRef).toBe('B');
    expect(() => h.db.prepare("INSERT INTO account_mappings (source_kind, source_id, account_ref) VALUES ('tip', NULL, 'C')").run()).toThrow(/UNIQUE/);
    expect(await h.adapter.deleteAccountMapping(again.id)).toBe(true);
    expect(await h.adapter.deleteAccountMapping(again.id)).toBe(false);

    await h.adapter.recordAccountingSync({ provider: 'qbo', businessDate: '2026-01-15', status: 'failed', externalRef: null, error: 'down' });
    await h.adapter.recordAccountingSync({ provider: 'qbo', businessDate: '2026-01-15', status: 'posted', externalRef: 'JE-1', error: null });
    expect(await h.adapter.listAccountingSyncs('qbo')).toEqual([
      { provider: 'qbo', businessDate: '2026-01-15', status: 'posted', externalRef: 'JE-1', error: null },
    ]);
  });
});

describe('journalToCsv', () => {
  it('quotes commas and defuses spreadsheet formulas', () => {
    const csv = journalToCsv([
      {
        date: '2026-01-15', debitCents: 100, creditCents: 100, unmapped: [],
        lines: [
          { sourceKind: 'revenue', sourceId: 'Toys, Games', label: 'Sales: Toys, Games', side: 'credit', cents: 100, accountRef: '=HYPERLINK("x")' },
          { sourceKind: 'tender', sourceId: 'cash', label: 'Tender: cash', side: 'debit', cents: 100, accountRef: '1000' },
        ],
      },
    ]);
    expect(csv).toBe(
      'Date,Account,Description,Debit,Credit\r\n' +
        '2026-01-15,"\'=HYPERLINK(""x"")","Sales: Toys, Games",,1.00\r\n' +
        '2026-01-15,1000,Tender: cash,1.00,\r\n'
    );
  });
});

describe('OffAccounting', () => {
  it('is unavailable, never a fake success', async () => {
    expect(OffAccounting.enabled).toBe(false);
    await expect(OffAccounting.testConnection()).rejects.toThrow(/No accounting provider/);
    await expect(OffAccounting.postDailySummary({ date: '2026-01-15', lines: [], debitCents: 0, creditCents: 0, unmapped: [] })).rejects.toThrow(/No accounting provider/);
  });
});
