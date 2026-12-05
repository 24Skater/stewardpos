import { ValidationError } from '../utils/errors';
import { toCents, toDollars } from './pricing';
import db from './database';
import { liabilityToDollars } from './giftCards';
import { MAX_RANGE_DAYS } from './journal';
import { dayRangeMs, storeTimezone, storeToday } from './invoices';
import { AGING_BUCKETS, type BucketTotals } from '../adapters/db/arAging';
import type {
  DrawerVarianceByRegister,
  NoSaleCount,
  PaymentMix,
  RegisterFilter,
  RegisterHourly,
  ReportRange,
  ReturnsByReason,
  ReturnsTotals,
  SalesByCashier,
  SalesByDay,
  TaxByRateRow,
  SalesByLocation,
  SalesByRegister,
  TopProduct,
} from '../adapters/db/reports.types';

/**
 * Reporting: what a range of trading added up to.
 *
 * Every figure here comes from persisted, server-repriced rows and is summed by
 * the database. The reports screens used to download the entire orders table and
 * add it up in the browser, which made every report a function of how many
 * orders the client could hold and quietly ruled out ever paginating the list
 * endpoints — a cap there would have turned "the month's takings" into "the
 * takings of the fifty orders that happened to come back".
 *
 * Sums are done in SQL. Anything *derived* from those sums — an average, a net
 * of refunds — is computed here in integer cents, for the reason set out in
 * `pricing.ts`: dollars as floating-point numbers do not survive division and
 * subtraction intact, and a report is read as a statement of fact.
 */

/** Bounds on `?limit=` for the top-products list. */
const TOP_PRODUCTS_DEFAULT = 10;
const TOP_PRODUCTS_MAX = 100;

/** How far back a report reaches when the caller does not say. */
const DEFAULT_RANGE_DAYS = 30;

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Turn one `?from=`/`?to=` value into an instant.
 *
 * Accepts a plain `YYYY-MM-DD` - what a date picker sends - or epoch
 * milliseconds, which is what the API hands out for every other timestamp and
 * therefore what a script written against it will have.
 *
 * A date-only value is a calendar day in the store's time zone (the same zone the books use):
 * `from` is that day's local midnight and `to` its last millisecond, so
 * `from=2026-08-01&to=2026-08-01` is a day's trading, and a 22:00 sale counts on its own local day.
 */
function parseBound(value: string, label: string, endOfDay: boolean, timeZone?: string): number {
  if (DATE_ONLY.test(value)) {
    const utcMidnight = Date.parse(`${value}T00:00:00.000Z`);
    if (Number.isNaN(utcMidnight) || new Date(utcMidnight).toISOString().slice(0, 10) !== value) {
      throw new ValidationError(`"${label}" is not a valid date`);
    }
    const { from, to } = dayRangeMs(value, value, timeZone);
    return endOfDay ? to : from;
  }

  const epoch = Number(value);
  if (!Number.isFinite(epoch)) {
    throw new ValidationError(`"${label}" must be a YYYY-MM-DD date or epoch milliseconds`);
  }
  return Math.trunc(epoch);
}

/** One optional `from`/`to` query value as an instant; every screen that filters by day goes through this. */
export async function parseInstantParam(
  value: string | undefined,
  label: string,
  endOfDay: boolean
): Promise<number | undefined> {
  return value === undefined || value === '' ? undefined : parseBound(value, label, endOfDay, await storeTimezone());
}

/**
 * The range a request is asking about.
 *
 * Defaults to the last {@link DEFAULT_RANGE_DAYS} days ending now, so an
 * unparameterised call returns something meaningful rather than everything ever
 * sold.
 */
export async function parseRange(
  query: { from?: string; to?: string },
  now: number = Date.now()
): Promise<ReportRange> {
  const timeZone = await storeTimezone();
  const to = query.to === undefined ? now : parseBound(query.to, 'to', true, timeZone);
  const from =
    query.from === undefined
      ? to - DEFAULT_RANGE_DAYS * MS_PER_DAY
      : parseBound(query.from, 'from', false, timeZone);

  if (from > to) {
    throw new ValidationError('The start of the range must not be after its end');
  }
  // Rounded so a 366-day span that crosses a 25-hour day is still 366 days.
  if (Math.round((to - from + 1) / MS_PER_DAY) > MAX_RANGE_DAYS) {
    throw new ValidationError(`A report covers at most ${MAX_RANGE_DAYS} days`);
  }

  return { from, to };
}

/** Clamp `?limit=` for top products. */
export function parseTopProductsLimit(value: string | undefined): number {
  if (value === undefined) return TOP_PRODUCTS_DEFAULT;

  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1) {
    throw new ValidationError('"limit" must be a whole number of at least 1');
  }
  return Math.min(limit, TOP_PRODUCTS_MAX);
}

/**
 * One `?registerIds=`-shaped query value into a clean id list.
 *
 * Express (via `qs`) turns `?registerIds=a&registerIds=b` into `['a', 'b']`
 * already, so a bare array is accepted as-is. A single value may itself be
 * comma-separated (`?registerIds=a,b`), which is split too, so either
 * convention a caller reaches for works. An empty result — nothing supplied,
 * or a multi-select cleared down to `?registerIds=` — comes back as
 * `undefined` rather than `[]`, so the SQL layer's "empty array means no
 * filter" rule stays in exactly one place instead of being duplicated here.
 */
function parseIdList(value: string | string[] | undefined): string[] | undefined {
  if (value === undefined) return undefined;

  const raw = Array.isArray(value) ? value : [value];
  const ids = raw
    .flatMap((entry) => entry.split(','))
    .map((id) => id.trim())
    .filter((id) => id.length > 0);

  return ids.length > 0 ? ids : undefined;
}

/**
 * The register/location/cashier narrowing every report endpoint now accepts,
 * on top of its date range. Additive and always optional — a request with
 * none of these query parameters gets back the same unfiltered report as
 * before this phase.
 */
export function parseRegisterFilter(query: {
  registerIds?: string | string[];
  locationIds?: string | string[];
  cashierUserIds?: string | string[];
}): RegisterFilter {
  return {
    registerIds: parseIdList(query.registerIds),
    locationIds: parseIdList(query.locationIds),
    cashierUserIds: parseIdList(query.cashierUserIds),
  };
}

export interface SalesSummary extends ReportRange {
  orderCount: number;
  gross: number;
  discounts: number;
  tax: number;
  net: number;
  /** Tips collected; never part of `net`. */
  tips: number;
  /** Donations taken less donations refunded; never part of `net`. */
  donations: number;
  /** Completed refunds raised in this range. */
  refunds: number;
  /** `net - refunds`: what the shop actually kept. */
  netAfterRefunds: number;
  avgTicket: number;
  /** Approved or pending returns — money not yet out, but committed. */
  pendingRefunds: number;
}

/**
 * The headline figures.
 *
 * Refunds are matched on the date the **return** was raised, not the date of the
 * sale it refers to. A report for last week that silently rewrote itself when
 * something sold in it came back this week would not reconcile with anything
 * printed from it earlier.
 */
export async function getSalesSummary(
  range: ReportRange,
  filter: RegisterFilter = {}
): Promise<SalesSummary> {
  const adapter = db.getAdapter();
  const [totals, returns] = await Promise.all([
    adapter.getSalesTotals(range, filter),
    adapter.getReturnsTotals(range, filter),
  ]);

  const netCents = toCents(totals.net);
  // A refunded donation never reduced net sales, so it does not come off them either.
  const refundCents = toCents(returns.refunded) - toCents(returns.donationRefunded);

  return {
    ...range,
    orderCount: totals.orderCount,
    gross: totals.gross,
    discounts: totals.discounts,
    tax: totals.tax,
    net: totals.net,
    tips: totals.tips,
    donations: toDollars(toCents(totals.donations) - toCents(returns.donationRefunded)),
    refunds: returns.refunded,
    netAfterRefunds: toDollars(netCents - refundCents),
    // Rounded to the cent rather than left as a repeating fraction: it is
    // displayed as money, and `$33.333333333333336` is not money.
    avgTicket: totals.orderCount === 0 ? 0 : toDollars(Math.round(netCents / totals.orderCount)),
    pendingRefunds: returns.pendingAmount,
  };
}

export async function getSalesByDay(
  range: ReportRange,
  filter: RegisterFilter = {}
): Promise<SalesByDay[]> {
  return db.getAdapter().getSalesByDay(range, filter);
}

export async function getTaxByRate(
  range: ReportRange,
  filter: RegisterFilter = {}
): Promise<TaxByRateRow[]> {
  return db.getAdapter().getTaxByRate(range, filter);
}

export async function getTopProducts(
  range: ReportRange,
  limit: number,
  filter: RegisterFilter = {}
): Promise<TopProduct[]> {
  return db.getAdapter().getTopProducts(range, limit, filter);
}

export async function getPaymentMix(
  range: ReportRange,
  filter: RegisterFilter = {}
): Promise<PaymentMix[]> {
  return db.getAdapter().getPaymentMix(range, filter);
}

export interface ReturnsSummary extends ReportRange, ReturnsTotals {
  byReason: ReturnsByReason[];
}

export async function getReturnsSummary(
  range: ReportRange,
  filter: RegisterFilter = {}
): Promise<ReturnsSummary> {
  const adapter = db.getAdapter();
  const [totals, byReason] = await Promise.all([
    adapter.getReturnsTotals(range, filter),
    adapter.getReturnsByReason(range, filter),
  ]);

  return { ...range, ...totals, byReason };
}

/**
 * `net` rounded to the cent per order, `0` rather than a division by zero.
 * Shared by the per-register and per-cashier compositions below — the same
 * rule `getSalesSummary` applies to the unfiltered range, applied per group.
 */
function averageTicket(net: number, orderCount: number): number {
  if (orderCount === 0) return 0;
  return toDollars(Math.round(toCents(net) / orderCount));
}

export interface RegisterSales extends SalesByRegister {
  avgTicket: number;
}

/** How many sales went through each till — the report this whole phase exists for. */
export async function getSalesByRegister(
  range: ReportRange,
  filter: RegisterFilter = {}
): Promise<RegisterSales[]> {
  const rows = await db.getAdapter().getSalesByRegister(range, filter);
  return rows.map((row) => ({ ...row, avgTicket: averageTicket(row.net, row.orderCount) }));
}

export interface CashierSales extends SalesByCashier {
  avgTicket: number;
}

/** Sales attributed to whoever rang them at checkout, not whoever is signed in now. */
export async function getSalesByCashier(
  range: ReportRange,
  filter: RegisterFilter = {}
): Promise<CashierSales[]> {
  const rows = await db.getAdapter().getSalesByCashier(range, filter);
  return rows.map((row) => ({ ...row, avgTicket: averageTicket(row.net, row.orderCount) }));
}

export async function getSalesByLocation(
  range: ReportRange,
  filter: RegisterFilter = {}
): Promise<SalesByLocation[]> {
  return db.getAdapter().getSalesByLocation(range, filter);
}

/** The report that catches problems: which drawers are closing short, and by how much. */
export async function getDrawerVarianceByRegister(
  range: ReportRange,
  filter: RegisterFilter = {}
): Promise<DrawerVarianceByRegister[]> {
  return db.getAdapter().getDrawerVarianceByRegister(range, filter);
}

/** The single best theft signal a POS can report on: drawers opened with nothing rung up. */
export async function getNoSaleCounts(
  range: ReportRange,
  filter: RegisterFilter = {}
): Promise<NoSaleCount[]> {
  return db.getAdapter().getNoSaleCounts(range, filter);
}

/** One register's trading by hour of its location's local day, for staffing decisions. */
export async function getRegisterHourly(
  range: ReportRange,
  registerId: string
): Promise<RegisterHourly[]> {
  return db.getAdapter().getRegisterHourly(range, registerId);
}

interface CapabilityBucket {
  registerCount: number;
  orderCount: number;
  net: number;
}

export interface DrawerCapabilitySplit {
  drawerCapable: CapabilityBucket;
  nonDrawerCapable: CapabilityBucket;
}

/**
 * Web-vs-drawer, as the user asked for it explicitly: how much of the
 * period's trading went through a till that can even hold cash.
 *
 * Derived here from `getSalesByRegister`'s own `hasCashDrawer` flag rather
 * than persisted anywhere — `type` (`fixed | mobile | web | kiosk`) is
 * descriptive of the till, but `hasCashDrawer` is the actual capability that
 * matters for this split, since a mobile or kiosk register may or may not
 * carry a drawer. Composed in integer cents: summing several rows' already-
 * rounded dollar amounts as JavaScript floating-point numbers can reintroduce
 * the same drift `pricing.ts` describes, even though each row arrived from
 * the database already exact.
 */
export async function getRegisterCapabilitySplit(
  range: ReportRange,
  filter: RegisterFilter = {}
): Promise<DrawerCapabilitySplit> {
  const registers = await db.getAdapter().getSalesByRegister(range, filter);

  const drawerCapable = { registerCount: 0, orderCount: 0, netCents: 0 };
  const nonDrawerCapable = { registerCount: 0, orderCount: 0, netCents: 0 };

  for (const register of registers) {
    const bucket = register.hasCashDrawer ? drawerCapable : nonDrawerCapable;
    bucket.registerCount += 1;
    bucket.orderCount += register.orderCount;
    bucket.netCents += toCents(register.net);
  }

  return {
    drawerCapable: {
      registerCount: drawerCapable.registerCount,
      orderCount: drawerCapable.orderCount,
      net: toDollars(drawerCapable.netCents),
    },
    nonDrawerCapable: {
      registerCount: nonDrawerCapable.registerCount,
      orderCount: nonDrawerCapable.orderCount,
      net: toDollars(nonDrawerCapable.netCents),
    },
  };
}

const toDollarBuckets = (b: BucketTotals): BucketTotals =>
  Object.fromEntries(AGING_BUCKETS.map((k) => [k, toDollars(b[k])])) as BucketTotals;

/**
 * Accounts-receivable aging as of a date (default: today in the store's timezone), in dollars.
 * Open invoices are bucketed by days past their due date; see `adapters/db/arAging`.
 */
export async function getArAging(asOf?: string) {
  if (asOf !== undefined && (!DATE_ONLY.test(asOf) || Number.isNaN(Date.parse(`${asOf}T00:00:00Z`)))) {
    throw new ValidationError('"asOf" must be a real date as YYYY-MM-DD');
  }
  const aging = await db.getAdapter().getArAging(asOf ?? (await storeToday()));
  return {
    asOf: aging.asOf,
    buckets: toDollarBuckets(aging.buckets),
    total: toDollars(aging.totalCents),
    customers: aging.customers.map((c) => ({
      customerId: c.customerId,
      customerName: c.customerName,
      buckets: toDollarBuckets(c.buckets),
      total: toDollars(c.totalCents),
    })),
  };
}

/** Gift card liability: outstanding as of `range.to`, and movement within the range, in dollars. */
export async function getGiftCardLiability(range: ReportRange) {
  return liabilityToDollars(await db.getAdapter().getGiftCardLiability(range));
}

export interface MarginProduct {
  productId: string;
  name: string;
  quantity: number;
  /** All sales of the product, dollars. */
  revenue: number;
  /** False when no unit sold had a recorded cost: the margin is unknown, not 100%. */
  hasCost: boolean;
  /** Revenue of the costed units only; the margin below is measured against it. */
  costedRevenue: number | null;
  cost: number | null;
  margin: number | null;
  marginPercent: number | null;
}

export interface MarginReport {
  products: MarginProduct[];
  /** Costed units only; products with no cost are left out of every total here. */
  totals: { costedRevenue: number; cost: number; margin: number; marginPercent: number | null; productsWithoutCost: number };
}

/** Percent to two places from integer cents; null when there is nothing to divide by. */
const percentOf = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part * 10000) / whole) / 100 : null);

/**
 * Margin per product: sale revenue less `unit_cost_cents` (the last received cost) times units sold.
 * Units whose variant has no cost are excluded from cost, margin and the totals; a product with no costed
 * unit reports null cost, margin and percent. Refunds are not netted out.
 */
export async function getMarginByProduct(range: ReportRange): Promise<MarginReport> {
  const rows = await db.getAdapter().getMarginRows(range);
  const products = rows.map((r): MarginProduct => {
    const hasCost = r.costedQuantity > 0;
    const marginCents = r.costedRevenueCents - r.costCents;
    return {
      productId: r.productId,
      name: r.name,
      quantity: r.quantity,
      revenue: toDollars(r.revenueCents),
      hasCost,
      costedRevenue: hasCost ? toDollars(r.costedRevenueCents) : null,
      cost: hasCost ? toDollars(r.costCents) : null,
      margin: hasCost ? toDollars(marginCents) : null,
      marginPercent: hasCost ? percentOf(marginCents, r.costedRevenueCents) : null,
    };
  });
  const costed = rows.filter((r) => r.costedQuantity > 0);
  const costedRevenue = costed.reduce((s, r) => s + r.costedRevenueCents, 0);
  const cost = costed.reduce((s, r) => s + r.costCents, 0);
  return {
    products,
    totals: {
      costedRevenue: toDollars(costedRevenue),
      cost: toDollars(cost),
      margin: toDollars(costedRevenue - cost),
      marginPercent: percentOf(costedRevenue - cost, costedRevenue),
      productsWithoutCost: rows.length - costed.length,
    },
  };
}
