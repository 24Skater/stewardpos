import { expect, it } from 'vitest';
import { describeSqlite, useFreshSqlite } from './sqliteHarness';
import type { NewInvoice } from '../invoices';

const AS_OF = '2026-06-30';
const dueDaysAgo = (n: number): string => new Date(Date.parse(`${AS_OF}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

describeSqlite('AR aging and marking sent on SQLite', () => {
  const h = useFreshSqlite();

  const lines = (customerId: string | null, cents: number): NewInvoice['source'] => ({
    kind: 'lines', customerId, subtotalCents: cents, taxCents: 0, totalCents: cents,
    lines: [{ description: 'Work', quantity: 1, unitPriceCents: cents, lineTotalCents: cents }],
  });

  const make = async (totalCents: number, dueDate: string, over: Partial<NewInvoice> = {}) =>
    (
      await h.adapter.createInvoice({
        status: 'sent', issueDate: '2026-01-01', dueDate, notes: null, actorId: null, nowMs: Date.now(),
        source: lines(null, totalCents),
        ...over,
      })
    ).invoice;

  const pay = (invoiceId: string, amountCents: number) =>
    h.adapter.recordInvoicePayment({
      invoiceId, method: 'card', amountCents, reference: null, registerId: null, drawerSessionId: null, actorId: null, nowMs: Date.now(),
    });

  it('buckets open invoices at every boundary and ignores void, paid and not-yet-issued ones', async () => {
    for (const d of [0, 1, 30, 31, 60, 61, 90, 91]) await make(100 + d, dueDaysAgo(d));
    const part = await make(1_000, dueDaysAgo(5));
    await pay(part.id, 400);
    const paid = await make(500, dueDaysAgo(5));
    await pay(paid.id, 500);
    const voided = await make(700, dueDaysAgo(5));
    await h.adapter.voidInvoice(voided.id);
    await make(900, dueDaysAgo(5), { issueDate: '2026-08-01' });
    await make(800, dueDaysAgo(5), { status: 'draft' }); // not billed yet, so not a receivable

    const aging = await h.adapter.getArAging(AS_OF);
    expect(aging.buckets).toEqual({
      current: 100,
      days1to30: 101 + 130 + 600,
      days31to60: 131 + 160,
      days61to90: 161 + 190,
      days90plus: 191,
    });
    expect(aging.totalCents).toBe(aging.customers.reduce((n, c) => n + c.totalCents, 0));
  });

  it('groups by customer', async () => {
    const ada = String((await h.adapter.createCustomer({ name: 'Ada', email: 'ada@example.com' })).id);
    await make(1_000, dueDaysAgo(2), { source: lines(ada, 1_000) });
    await make(2_000, dueDaysAgo(45), { source: lines(ada, 2_000) });
    const aging = await h.adapter.getArAging(AS_OF);
    expect(aging.customers).toHaveLength(1);
    expect(aging.customers[0]).toMatchObject({ customerId: ada, customerName: 'Ada', totalCents: 3_000 });
    expect(aging.customers[0].buckets.days31to60).toBe(2_000);
  });

  it('moves only a draft to sent', async () => {
    const draft = await make(1_000, dueDaysAgo(0), { status: 'draft' });
    expect(await h.adapter.markInvoiceSent(draft.id)).toBe(true);
    expect((await h.adapter.getInvoice(draft.id))?.status).toBe('sent');
    expect(await h.adapter.markInvoiceSent(draft.id)).toBe(false);
  });
});
