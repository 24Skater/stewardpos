import { formatInvoiceNumber } from './invoices';
import type { DbRow } from './types';

/**
 * Accounts-receivable aging, shared by both adapters so SQLite and Postgres cannot disagree about a
 * bucket edge. The adapters select the open invoices; the bucketing is here, in integer cents.
 */

export const AGING_BUCKETS = ['current', 'days1to30', 'days31to60', 'days61to90', 'days90plus'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

/** An open invoice as the adapters read it: not void, not paid, balance above zero. */
export interface OpenInvoiceRow {
  invoiceId: string;
  displayNumber: string;
  customerId: string | null;
  customerName: string | null;
  /** `YYYY-MM-DD`. */
  dueDate: string;
  balanceCents: number;
}

export type BucketTotals = Record<AgingBucket, number>;

export interface ArAgingCustomer {
  customerId: string | null;
  customerName: string | null;
  buckets: BucketTotals;
  totalCents: number;
}

export interface ArAging {
  asOf: string;
  buckets: BucketTotals;
  totalCents: number;
  /** Open invoices behind `totalCents`. */
  invoiceCount: number;
  customers: ArAgingCustomer[];
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Whole days from `dueDate` to `asOf`; both are `YYYY-MM-DD`, read as UTC so no zone or DST can shift a day. */
export function daysPastDue(dueDate: string, asOf: string): number {
  return Math.round((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / MS_PER_DAY);
}

export function bucketFor(days: number): AgingBucket {
  if (days <= 0) return 'current';
  if (days <= 30) return 'days1to30';
  if (days <= 60) return 'days31to60';
  if (days <= 90) return 'days61to90';
  return 'days90plus';
}

const emptyBuckets = (): BucketTotals => ({ current: 0, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 });

export function buildArAging(rows: OpenInvoiceRow[], asOf: string): ArAging {
  const buckets = emptyBuckets();
  const byCustomer = new Map<string, ArAgingCustomer>();
  let totalCents = 0;
  for (const row of rows) {
    const bucket = bucketFor(daysPastDue(row.dueDate, asOf));
    buckets[bucket] += row.balanceCents;
    totalCents += row.balanceCents;
    const key = row.customerId ?? '';
    const customer = byCustomer.get(key) ?? {
      customerId: row.customerId,
      customerName: row.customerName,
      buckets: emptyBuckets(),
      totalCents: 0,
    };
    customer.buckets[bucket] += row.balanceCents;
    customer.totalCents += row.balanceCents;
    byCustomer.set(key, customer);
  }
  const customers = [...byCustomer.values()].sort(
    (a, b) => b.totalCents - a.totalCents || String(a.customerName).localeCompare(String(b.customerName))
  );
  return { asOf, buckets, totalCents, invoiceCount: rows.length, customers };
}

export function openInvoiceFromRow(r: DbRow): OpenInvoiceRow {
  return {
    invoiceId: String(r.id),
    displayNumber: formatInvoiceNumber(Number(r.number)),
    customerId: r.customer_id ?? null,
    customerName: r.customer_name ?? null,
    dueDate: String(r.due_date),
    balanceCents: Number(r.balance_cents),
  };
}
