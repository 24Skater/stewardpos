/**
 * Shared types for the database adapters.
 */

export interface TaxJurisdiction {
  id: string;
  name: string;
}

/** Rates are basis points: 8.25% is 825. */
export interface TaxRate {
  id: string;
  jurisdictionId: string;
  name: string;
  rateBps: number;
  active: boolean;
}

export type TaxClassKind = 'taxable' | 'exempt' | 'rates';

export interface TaxClass {
  id: string;
  name: string;
  kind: TaxClassKind;
  rateIds: string[];
}

/** One row of order_tax_lines, in cents, as written by createOrder. */
export interface OrderTaxLineInput {
  rateId: string | null;
  name: string;
  rateBps: number;
  taxableCents: number;
  taxCents: number;
}

export type TaxRateInput = Omit<TaxRate, 'id'>;
export type TaxClassInput = Omit<TaxClass, 'id'>;

import { toCents, toDollars } from '../../services/pricing';

/** Prices are dollars here, like every other product price the API publishes. */
export interface ModifierOption {
  id: string;
  groupId: string;
  name: string;
  priceDelta: number;
  sortOrder: number;
  isDefault: boolean;
  soldOut: boolean;
}

export interface ModifierGroup {
  id: string;
  name: string;
  defaultMinSelections: number;
  /** Null means no limit. */
  defaultMaxSelections: number | null;
  defaultIsRequired: boolean;
  options: ModifierOption[];
}

export type ModifierGroupInput = Omit<ModifierGroup, 'id' | 'options'>;
export type ModifierOptionInput = Omit<ModifierOption, 'id' | 'groupId'>;

/** A group as one product sells it: the binding's overrides already applied. */
export interface ProductModifierGroup {
  groupId: string;
  name: string;
  sortOrder: number;
  minSelections: number;
  maxSelections: number | null;
  isRequired: boolean;
  options: ModifierOption[];
}

/** Null overrides inherit the group default. */
export interface ProductModifierBinding {
  groupId: string;
  sortOrder: number;
  overrideMin: number | null;
  overrideMax: number | null;
  overrideIsRequired: boolean | null;
}

/** A chosen option as snapshotted on an order line. */
export interface OrderItemModifier {
  optionId: string | null;
  name: string;
  priceDelta: number;
}


/**
 * A raw row as returned by a database driver.
 *
 * Columns are indexed rather than declared per entity because these adapters run
 * hand-written SQL whose result shape varies per query — `SELECT *` alongside joins
 * and aliased aggregates such as `GROUP_CONCAT(r.id) as role_ids` or
 * `json_agg(...) as roles`. A row is only meaningful once the mapper directly below
 * its query has interpreted it.
 *
 * This is deliberately permissive and is **not** a substitute for typing the data
 * layer properly. It exists so the project has a compiling floor; real per-query
 * result types belong with the data-layer rework in Phase 1, where the SQL and its
 * mappers are being rewritten anyway. Prefer narrowing at the mapper over widening
 * this type further.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DbRow = Record<string, any>;

/**
 * Read a collection field off an untyped payload.
 *
 * Adapter methods take `Record<string, unknown>` payloads, so nested collections
 * arrive untyped. Returns an empty array for anything that is not an array, which
 * also removes a real hazard: the previous `payload.items.length` accesses would
 * throw at runtime whenever the field was present but not an array.
 */
export function asRows(value: unknown): DbRow[] {
  return Array.isArray(value) ? value : [];
}

/**
 * Cents column to dollars for the API. node-pg returns BIGINT (and SUM of it,
 * which is NUMERIC) as a string, so the value is always coerced with Number first.
 */
export function centsToDollars(cents: unknown): number {
  return toDollars(Number(cents));
}

/** As `centsToDollars`, but keeps null/undefined (nullable columns). */
export function centsToDollarsOrNull(cents: unknown): number | null {
  return cents == null ? null : centsToDollars(cents);
}

/** A `refund_transactions` row, with the cents column published as dollars `amount`. */
export function mapRefundTransactionRow(row: DbRow): DbRow {
  const { amount_cents: amountCents, ...rest } = row;
  return { ...rest, amount: centsToDollars(amountCents) };
}

/** Nullable dollars from a payload to cents; null/undefined stay null. */
export function toCentsOrNull(dollars: unknown): number | null {
  return dollars == null ? null : toCents(Number(dollars));
}

/** The open-price columns of a `products` row, in cents; null bounds mean "store default". */
export function openPriceFields(row: DbRow): {
  openPrice: boolean;
  openPriceMinCents: number | null;
  openPriceMaxCents: number | null;
} {
  return {
    openPrice: Boolean(row.open_price),
    openPriceMinCents: row.open_price_min_cents == null ? null : Number(row.open_price_min_cents),
    openPriceMaxCents: row.open_price_max_cents == null ? null : Number(row.open_price_max_cents),
  };
}

/** One tile of the favorites grid; `registerId` null is the store-wide grid. */
export interface QuickKey {
  id: string;
  registerId: string | null;
  productId: string;
  position: number;
}

export interface MessageLogEntry {
  channel: 'email' | 'sms';
  template: string;
  recipient: string;
  status: 'sent' | 'failed' | 'logged' | 'suppressed';
  providerMessageId?: string;
  error?: string;
  /** 'platform' when sent through the platform add-on; counts toward the daily cap. */
  via?: 'platform';
}

export interface MessageTemplateRow {
  key: string;
  channel: 'email' | 'sms';
  subject: string;
  body: string;
  enabled: boolean;
}

export function mapMessageTemplateRow(row: DbRow): MessageTemplateRow {
  return {
    key: row.key,
    channel: row.channel,
    subject: row.subject,
    body: row.body,
    enabled: row.enabled === true || row.enabled === 1,
  };
}

/** `created_at` is a Date on Postgres and epoch ms on SQLite; the API publishes epoch ms. */
export function mapMessageLogRow(row: DbRow): DbRow {
  return {
    id: row.id,
    channel: row.channel,
    template: row.template,
    recipient: row.recipient,
    status: row.status,
    providerMessageId: row.provider_message_id ?? null,
    error: row.error ?? null,
    createdAt: new Date(row.created_at).getTime(),
  };
}

/**
 * What the till is about to charge, recorded before the card is presented.
 *
 * Shared between the adapters rather than duplicated in each, so the two
 * implementations of the same table cannot drift apart in what they accept.
 * See migration 022 for why this exists and why it is not an order.
 */
export interface PaymentAttemptCreate {
  orgId?: string | null;
  registerId?: string | null;
  cashierUserId?: string | null;
  shiftId?: string | null;
  /** The server's own priced figure, in minor units. */
  amountCents: number;
  currency: string;
  provider: string;
  /** The priced cart, so an unreconciled charge says what it was for. */
  cartSnapshot?: unknown;
}

export type PaymentAttemptStatus =
  | 'pending'
  | 'authorized'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface PaymentAttemptUpdate {
  status?: PaymentAttemptStatus;
  chargeId?: string | null;
  orderId?: string | null;
  failureReason?: string | null;
}

export interface PaymentAttempt {
  id: string;
  orgId: string | null;
  registerId: string | null;
  cashierUserId: string | null;
  shiftId: string | null;
  amountCents: number;
  currency: string;
  provider: string;
  chargeId: string | null;
  status: PaymentAttemptStatus;
  failureReason: string | null;
  orderId: string | null;
  cartSnapshot: unknown;
  createdAt: number;
  updatedAt: number;
}

export function mapModifierOption(r: DbRow): ModifierOption {
  return {
    id: r.id,
    groupId: r.group_id,
    name: r.name,
    priceDelta: centsToDollars(r.price_delta_cents),
    sortOrder: Number(r.sort_order),
    isDefault: Boolean(r.is_default),
    soldOut: Boolean(r.sold_out),
  };
}

/** Rows come back in the order the caller wants them; options are grouped, not re-sorted. */
export function buildModifierGroups(groups: DbRow[], options: DbRow[]): ModifierGroup[] {
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    defaultMinSelections: Number(g.default_min_selections),
    defaultMaxSelections: g.default_max_selections == null ? null : Number(g.default_max_selections),
    defaultIsRequired: Boolean(g.default_is_required),
    options: options.filter((o) => o.group_id === g.id).map(mapModifierOption),
  }));
}

/** `rows` join a binding to its group; `options` are the live options of those groups. */
export function buildProductModifierGroups(rows: DbRow[], options: DbRow[]): ProductModifierGroup[] {
  return rows.map((r) => {
    const max = r.override_max ?? r.default_max_selections;
    return {
      groupId: r.group_id,
      name: r.name,
      sortOrder: Number(r.sort_order),
      minSelections: Number(r.override_min ?? r.default_min_selections),
      maxSelections: max == null ? null : Number(max),
      isRequired: Boolean(r.override_is_required ?? r.default_is_required),
      options: options.filter((o) => o.group_id === r.group_id).map(mapModifierOption),
    };
  });
}

export const DUPLICATE_EXTERNAL_ORDER = 'DUPLICATE_EXTERNAL_ORDER';

/** True when a driver error is the (org, source, external id) unique index refusing a second copy of an inbound order. */
export function isDuplicateExternalOrder(error: unknown): boolean {
  const e = error as { code?: string; constraint?: string; message?: string } | null;
  return e?.code === '23505'
    ? e.constraint === 'uq_orders_external'
    : e?.code === 'SQLITE_CONSTRAINT_UNIQUE' && String(e.message).includes('orders.external_id');
}

export const DUPLICATE_IDEMPOTENCY_KEY = 'DUPLICATE_IDEMPOTENCY_KEY';

/** True when a driver error is the (org, idempotency key) unique index refusing a second copy of a queued sale. */
export function isDuplicateIdempotencyKey(error: unknown): boolean {
  const e = error as { code?: string; constraint?: string; message?: string } | null;
  return e?.code === '23505'
    ? e.constraint === 'uq_orders_idempotency'
    : e?.code === 'SQLITE_CONSTRAINT_UNIQUE' && String(e.message).includes('orders.idempotency_key');
}

/** The columns migration 055 added to `orders`; the same shape for both adapters (SQLite stores booleans as 0/1). */
export function mapInboundOrderFields(r: DbRow): DbRow {
  return {
    externalSource: r.external_source ?? null,
    externalId: r.external_id ?? null,
    customerName: r.customer_name ?? null,
    fulfillmentStatus: r.fulfillment_status ?? null,
    pickupCode: r.pickup_code ?? null,
    paid: r.paid === undefined || r.paid === null ? true : Boolean(r.paid),
    externalPaidCents: r.external_paid_cents == null ? null : Number(r.external_paid_cents),
    priceMismatch: Boolean(r.price_mismatch),
    cancelClaimedAt: r.cancel_claimed_at == null ? null : Number(r.cancel_claimed_at),
    // Migration 070 (offline sales). The diff is in cents: repriced total minus the total the cashier saw.
    idempotencyKey: r.idempotency_key ?? null,
    offlineCreatedAt: r.offline_created_at == null ? null : Number(r.offline_created_at),
    offlinePriceDiffCents: r.offline_price_diff_cents == null ? null : Number(r.offline_price_diff_cents),
  };
}

/** The `order.status_changed` webhook payload: ids and states only, no customer details. */
export function statusChangedPayload(row: DbRow, from: string, to: string, extra: DbRow = {}): DbRow {
  return { orderId: row.id, externalSource: row.external_source ?? null, externalId: row.external_id ?? null, pickupCode: row.pickup_code ?? null, from, to, paid: Boolean(row.paid), ...extra };
}

/** Who returns an order's money when it is cancelled: nobody (unpaid), this store, or the sender (paid externally). */
export type CancelRefund = 'none' | 'store' | 'external';

/** Cancellable before hand-over; the claim and the final move both check it. */
export const CANCELLABLE_STATUSES = ['SUBMITTED', 'CONFIRMED', 'READY', 'AWAITING_PICKUP'] as const;

/** A cancel claim older than this is taken to be a crashed request and may be taken over. */
export const CANCEL_CLAIM_STALE_MS = 5 * 60 * 1000;

/** What a pickup lookup matches on; each pattern is null when the typed text cannot be that kind of key. */
export interface PickupSearch {
  code: string | null;
  namePattern: string | null;
  phonePattern: string | null;
}

/** What the counter records when it takes payment for an order that arrived unpaid. */
export interface PickupPaymentInput {
  payments: Array<{ method: string; amount: number; reference?: string; tenderTypeId?: string; tenderName?: string }>;
  paymentMethod: string;
  amountTendered?: number;
  changeGiven?: number;
  registerId: string;
  cashierUserId?: string;
  drawerSessionId: string | null;
  giftCardActorId: string | null;
}

export function mapOrderItemModifierRow(r: DbRow): OrderItemModifier {
  return { optionId: r.option_id ?? null, name: r.name, priceDelta: centsToDollars(r.price_delta_cents) };
}

/** A sign-in identity with the active users rows linked to it, one per org (T-62b). */
export interface LoginIdentity {
  id: string;
  email: string;
  passwordHash: string;
  passwordFailedCount: number;
  /** Epoch milliseconds, or null. */
  passwordLockedUntil: number | null;
  mustChangePassword: boolean;
  sessionVersion: number;
  memberships: { orgId: string; userId: string }[];
  /** Linked rows that are not active: only for telling a correct password that the account is off (T-62e). Never grants access. */
  inactiveMemberships: { orgId: string; userId: string }[];
}

/** What every authenticated request needs from the identity behind it. */
export interface IdentityAuthState {
  sessionVersion: number;
  mustChangePassword: boolean;
}
