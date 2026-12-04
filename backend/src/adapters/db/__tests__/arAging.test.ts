import { describe, it, expect } from 'vitest';
import { bucketFor, buildArAging, daysPastDue, type OpenInvoiceRow } from '../arAging';

const AS_OF = '2026-06-30';
const dueDaysAgo = (n: number): string => new Date(Date.parse(`${AS_OF}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

describe('AR aging buckets', () => {
  it.each([
    [-5, 'current'], [0, 'current'], [1, 'days1to30'], [30, 'days1to30'], [31, 'days31to60'], [60, 'days31to60'],
    [61, 'days61to90'], [90, 'days61to90'], [91, 'days90plus'], [400, 'days90plus'],
  ] as const)('puts %i days past due in %s', (days, bucket) => {
    expect(bucketFor(days)).toBe(bucket);
    expect(bucketFor(daysPastDue(dueDaysAgo(days), AS_OF))).toBe(bucket);
  });

  it('counts whole days across a month end and a leap day', () => {
    expect(daysPastDue('2024-02-28', '2024-03-01')).toBe(2);
    expect(daysPastDue('2026-07-01', AS_OF)).toBe(-1);
  });

  it('totals per bucket and per customer, largest customer first', () => {
    const row = (id: string, customerId: string | null, name: string | null, daysAgo: number, balanceCents: number): OpenInvoiceRow => ({
      invoiceId: id, displayNumber: id, customerId, customerName: name, dueDate: dueDaysAgo(daysAgo), balanceCents,
    });
    const aging = buildArAging(
      [row('a', 'c1', 'Ada', 0, 1_000), row('b', 'c1', 'Ada', 31, 2_500), row('c', 'c2', 'Bo', 91, 9_000), row('d', null, null, 1, 100)],
      AS_OF
    );
    expect(aging.buckets).toEqual({ current: 1_000, days1to30: 100, days31to60: 2_500, days61to90: 0, days90plus: 9_000 });
    expect(aging.totalCents).toBe(12_600);
    expect(aging.invoiceCount).toBe(4);
    expect(aging.customers.map((c) => [c.customerName, c.totalCents])).toEqual([['Bo', 9_000], ['Ada', 3_500], [null, 100]]);
    expect(aging.customers[1].buckets.days31to60).toBe(2_500);
  });

  it('is all zero with no open invoices', () => {
    expect(buildArAging([], AS_OF)).toEqual({
      asOf: AS_OF,
      buckets: { current: 0, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 },
      totalCents: 0,
      invoiceCount: 0,
      customers: [],
    });
  });
});
