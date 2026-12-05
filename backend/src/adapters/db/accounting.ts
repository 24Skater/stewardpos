import { GIFT_CARD_LINE_ID } from './giftCardLedger';
import { DONATION_LINE_ID } from './donations';
import { CUSTOM_REF_PREFIX } from './tenderTypes';
import type { DbRow } from './types';

export function mappingFromRow(r: DbRow): AccountMapping {
  return { id: String(r.id), sourceKind: String(r.source_kind), sourceId: r.source_id == null ? null : String(r.source_id), accountRef: String(r.account_ref) };
}

export function syncFromRow(r: DbRow): AccountingSync {
  return {
    provider: String(r.provider),
    businessDate: String(r.business_date).slice(0, 10),
    status: r.status as AccountingSyncStatus,
    externalRef: r.external_ref == null ? null : String(r.external_ref),
    error: r.error == null ? null : String(r.error),
  };
}

export type AccountingEnvironment = 'sandbox' | 'production';

/** A shop's link to one accounting provider (T-40). `credentials` is still encrypted JSON; the service opens it. */
export interface AccountingConnection {
  provider: string;
  credentials: string | null;
  realmId: string | null;
  environment: AccountingEnvironment;
  /** The single-use half of the OAuth state, null once spent. */
  connectNonce: string | null;
  connectExpiresAt: number | null;
  connectedAt: number | null;
}

const asNumber = (v: unknown): number | null => (v == null ? null : Number(v));
const asString = (v: unknown): string | null => (v == null ? null : String(v));

export function connectionFromRow(r: DbRow): AccountingConnection {
  return {
    provider: String(r.provider),
    credentials: asString(r.credentials),
    realmId: asString(r.realm_id),
    environment: r.environment === 'sandbox' ? 'sandbox' : 'production',
    connectNonce: asString(r.connect_nonce),
    connectExpiresAt: asNumber(r.connect_expires_at),
    connectedAt: asNumber(r.connected_at),
  };
}

export const CONNECTION_COLUMNS = 'provider, credentials, realm_id, environment, connect_nonce, connect_expires_at, connected_at';

/**
 * What the journal is built from (T-39). The adapters return flat facts and `services/journal.ts` turns
 * them into balanced debit/credit lines, so the accounting rules live in one place for both dialects.
 */

/** Where a fact comes from; the amount is always positive and the kind says which way it moves. */
export type JournalFactKind =
  | 'revenue' // item sales by category, before discounts
  | 'discount'
  | 'tip'
  | 'gift_card_sold'
  | 'donation'
  | 'tax' // per rate name
  | 'tax_included' // tax already inside the prices of an inclusive sale
  | 'tender' // per payment method, sales and invoice payments
  | 'invoice_payment'
  | 'refund' // refunded item value, less donations
  | 'refund_donation'
  | 'refund_tax'
  | 'refund_tip'
  | 'refund_tender'
  | 'refund_adjustment'; // restocking fee, and tax included in refunded prices

export interface JournalFact {
  /** Epoch ms of the sale, refund or payment. */
  ts: number;
  kind: JournalFactKind;
  /** Category, rate name or payment method; '' when the kind has no breakdown. */
  ref: string;
  cents: number;
  /** Name of the campaign the sale (or the sale a refund came from) was tagged with; '' or absent when none. */
  campaign?: string;
}

export interface AccountMapping {
  id: string;
  sourceKind: string;
  sourceId: string | null;
  accountRef: string;
}

export type AccountingSyncStatus = 'pending' | 'posted' | 'failed';

export interface AccountingSync {
  provider: string;
  businessDate: string;
  status: AccountingSyncStatus;
  externalRef: string | null;
  error: string | null;
}

/** The per-dialect pieces of the one facts query. */
export interface JournalDialect {
  /** An epoch-ms expression for a timestamp column. */
  ts: (col: string) => string;
  /** A predicate keeping a timestamp column within the requested window. */
  within: (col: string) => string;
}

const SALE_TAX = 'Sales tax';
// An unpaid pay-at-pickup order has taken no money and a cancelled one never will; neither is a sale yet.
// shortcut: a pickup order paid later posts on its order day, not its payment day; move to the payment date if books need it.
const LIVE_ORDER = "o.paid AND COALESCE(o.fulfillment_status, '') <> 'CANCELED'";
const GIFT = `'${GIFT_CARD_LINE_ID}'`;
const DONATION = `'${DONATION_LINE_ID}'`;
// The campaign a fact belongs to: an order's own, or for a refund the one on the sale it came from.
const ORDER_CAMPAIGN = `COALESCE((SELECT c.name FROM campaigns c WHERE c.id = o.campaign_id), '')`;
const REFUND_CAMPAIGN = `COALESCE((SELECT c.name FROM orders oo JOIN campaigns c ON c.id = oo.campaign_id WHERE oo.id = r.original_order_id), '')`;

/** A payment's journal source: its method, or `custom:<tender type id>` so a rename never moves its account. */
const tenderRef = (alias: string) =>
  `CASE WHEN ${alias}.method = 'custom' THEN '${CUSTOM_REF_PREFIX}' || COALESCE(CAST(${alias}.tender_type_id AS TEXT), '') ELSE LOWER(${alias}.method) END`;

/**
 * One UNION of every fact in the window. Orders, refunds and invoice payments are separate sources, so a
 * payment recorded against an invoice never doubles as a sale. A refund written before per-rate tax lines
 * existed has none; its tax is the single `returns.tax_total_cents` under the generic name.
 */
export function journalFactsSql(d: JournalDialect): string {
  const sale = (kind: string, ref: string, cents: string, where = 'TRUE') =>
    `SELECT ${d.ts('o.created_at')} AS ts, '${kind}' AS kind, ${ref} AS ref, ${cents} AS cents, ${ORDER_CAMPAIGN} AS campaign
     FROM orders o WHERE ${d.within('o.created_at')} AND ${LIVE_ORDER} AND ${where}`;
  const refund = (kind: string, ref: string, cents: string, where = 'TRUE') =>
    `SELECT ${d.ts('r.created_at')} AS ts, '${kind}' AS kind, ${ref} AS ref, ${cents} AS cents, ${REFUND_CAMPAIGN} AS campaign
     FROM returns r WHERE r.status = 'completed' AND ${d.within('r.created_at')} AND ${where}`;
  const taxIncluded = '(o.subtotal_cents - o.discount_total_cents + o.tax_total_cents + o.tip_cents - o.total_cents)';
  // Donation lines come back out of the refund's item value onto their own source, so each side still balances.
  const refundedDonation = `COALESCE((SELECT SUM(ri.line_total_cents) FROM return_items ri WHERE ri.return_id = r.id AND ri.product_id = ${DONATION}), 0)`;
  const refundAdjustment = '(r.subtotal_cents + r.tax_total_cents + r.tip_cents - r.total_cents)';

  return [
    `SELECT ${d.ts('o.created_at')} AS ts, 'revenue' AS kind, COALESCE(p.category, '') AS ref,
            CAST(SUM(oi.line_total_cents) AS BIGINT) AS cents, ${ORDER_CAMPAIGN} AS campaign
     FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN products p ON p.id = oi.product_id
     WHERE ${d.within('o.created_at')} AND ${LIVE_ORDER} AND (oi.product_id IS NULL OR oi.product_id NOT IN (${GIFT}, ${DONATION}))
     GROUP BY o.id, o.created_at, o.campaign_id, p.category`,
    sale('discount', `''`, 'o.discount_total_cents', 'o.discount_total_cents <> 0'),
    sale('tip', `''`, 'o.tip_cents', 'o.tip_cents <> 0'),
    sale('gift_card_sold', `''`, 'o.gift_card_sold_cents', 'o.gift_card_sold_cents <> 0'),
    sale('donation', `''`, 'o.donation_cents', 'o.donation_cents <> 0'),
    sale('tax_included', `''`, taxIncluded, `${taxIncluded} <> 0`),
    `SELECT ${d.ts('o.created_at')} AS ts, 'tax' AS kind, t.name AS ref, t.tax_cents AS cents, ${ORDER_CAMPAIGN} AS campaign
     FROM order_tax_lines t JOIN orders o ON o.id = t.order_id
     WHERE t.return_id IS NULL AND t.tax_cents <> 0 AND ${d.within('o.created_at')} AND ${LIVE_ORDER}`,
    sale('tax', `'${SALE_TAX}'`, 'o.tax_total_cents',
      `o.tax_total_cents <> 0 AND NOT EXISTS (SELECT 1 FROM order_tax_lines t WHERE t.order_id = o.id AND t.return_id IS NULL)`),
    `SELECT ${d.ts('o.created_at')} AS ts, 'tender' AS kind, ${tenderRef('p')} AS ref, p.amount_cents AS cents, ${ORDER_CAMPAIGN} AS campaign
     FROM payments p JOIN orders o ON o.id = p.order_id WHERE ${d.within('o.created_at')} AND ${LIVE_ORDER}`,
    // Orders from before split tender have no payments rows; their own method stands for the whole total.
    sale('tender', 'LOWER(o.payment_method)', 'o.total_cents',
      `NOT EXISTS (SELECT 1 FROM payments p2 WHERE p2.order_id = o.id)`),
    `SELECT ${d.ts('ip.created_at')} AS ts, 'tender' AS kind, ${tenderRef('ip')} AS ref, ip.amount_cents AS cents, '' AS campaign
     FROM invoice_payments ip WHERE ${d.within('ip.created_at')}`,
    `SELECT ${d.ts('ip.created_at')} AS ts, 'invoice_payment' AS kind, '' AS ref, ip.amount_cents AS cents, '' AS campaign
     FROM invoice_payments ip WHERE ${d.within('ip.created_at')}`,
    refund('refund', `''`, `(r.subtotal_cents - ${refundedDonation})`, `(r.subtotal_cents - ${refundedDonation}) <> 0`),
    refund('refund_donation', `''`, refundedDonation, `${refundedDonation} <> 0`),
    `SELECT ${d.ts('r.created_at')} AS ts, 'refund_tax' AS kind, t.name AS ref, -t.tax_cents AS cents, ${REFUND_CAMPAIGN} AS campaign
     FROM order_tax_lines t JOIN returns r ON r.id = t.return_id
     WHERE r.status = 'completed' AND t.tax_cents <> 0 AND ${d.within('r.created_at')}`,
    refund('refund_tax', `'${SALE_TAX}'`, 'r.tax_total_cents',
      `r.tax_total_cents <> 0 AND NOT EXISTS (SELECT 1 FROM order_tax_lines t WHERE t.return_id = r.id)`),
    refund('refund_tip', `''`, 'r.tip_cents', 'r.tip_cents <> 0'),
    // 'original_payment' is not a tender: the refund goes back where the biggest part of the sale came from.
    refund('refund_tender',
      `COALESCE(NULLIF(LOWER(r.refund_method), 'original_payment'),
        (SELECT ${tenderRef('p3')} FROM payments p3 WHERE p3.order_id = r.original_order_id ORDER BY p3.amount_cents DESC LIMIT 1),
        'other')`,
      'r.total_cents', 'r.total_cents <> 0'),
    refund('refund_adjustment', `''`, refundAdjustment, `${refundAdjustment} <> 0`),
  ].join('\nUNION ALL\n');
}
