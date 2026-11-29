import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, tag, type Harness } from './harness';
import type { NewInvoice } from '../../invoices';

/**
 * AR aging and mark-sent against a real Postgres. The database is shared, so the report is asked
 * "as of" 2005: every invoice other suites create is issued later and cannot appear. Rows are found
 * by the ids this file created.
 */
let h: Harness;
const mark = tag();
const invoiceIds: string[] = [];
const customerIds: string[] = [];
const AS_OF = '2005-06-30';
const dueDaysAgo = (n: number): string => new Date(Date.parse(`${AS_OF}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  h = await connect();
}, 30_000);

afterAll(async () => {
  await h.query("DELETE FROM outbox_events WHERE payload->>'id' = ANY($1)", [invoiceIds]);
  await h.query('DELETE FROM invoices WHERE id = ANY($1::uuid[])', [invoiceIds]);
  await h.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [customerIds]);
  await h.close();
});

async function make(totalCents: number, dueDate: string, over: Partial<NewInvoice> = {}, customerId: string | null = null) {
  const { invoice } = await h.adapter.createInvoice({
    status: 'sent', issueDate: '2004-01-01', dueDate, notes: null, actorId: null, nowMs: Date.now(),
    source: {
      kind: 'lines', customerId, subtotalCents: totalCents, taxCents: 0, totalCents,
      lines: [{ description: 'Work', quantity: 1, unitPriceCents: totalCents, lineTotalCents: totalCents }],
    },
    ...over,
  });
  invoiceIds.push(invoice.id);
  return invoice;
}

const pay = (invoiceId: string, amountCents: number) =>
  h.adapter.recordInvoicePayment({
    invoiceId, method: 'card', amountCents, reference: null, registerId: null, drawerSessionId: null, actorId: null, nowMs: Date.now(),
  });

describe('AR aging on Postgres', () => {
  it('buckets open invoices at every boundary and ignores void, paid and not-yet-issued ones', async () => {
    const customerId = String((await h.adapter.createCustomer({ name: `${mark} Ada`, email: `${mark}@example.com` })).id);
    customerIds.push(customerId);
    for (const d of [0, 1, 30, 31, 60, 61, 90, 91]) await make(100 + d, dueDaysAgo(d), {}, customerId);
    const part = await make(1_000, dueDaysAgo(5), {}, customerId);
    await pay(part.id, 400);
    const paid = await make(500, dueDaysAgo(5), {}, customerId);
    await pay(paid.id, 500);
    const voided = await make(700, dueDaysAgo(5), {}, customerId);
    await h.adapter.voidInvoice(voided.id);
    await make(900, dueDaysAgo(5), { issueDate: '2005-08-01' }, customerId);
    await make(800, dueDaysAgo(5), { status: 'draft' }, customerId); // not billed yet, so not a receivable

    const aging = await h.adapter.getArAging(AS_OF);
    const mine = aging.customers.find((c) => c.customerId === customerId);
    expect(mine?.customerName).toBe(`${mark} Ada`);
    expect(mine?.buckets).toEqual({
      current: 100,
      days1to30: 101 + 130 + 600,
      days31to60: 131 + 160,
      days61to90: 161 + 190,
      days90plus: 191,
    });
  });

  it('moves only a draft to sent', async () => {
    const draft = await make(1_000, dueDaysAgo(0), { status: 'draft' });
    expect(await h.adapter.markInvoiceSent(draft.id)).toBe(true);
    expect((await h.adapter.getInvoice(draft.id))?.status).toBe('sent');
    expect(await h.adapter.markInvoiceSent(draft.id)).toBe(false);
  });
});
