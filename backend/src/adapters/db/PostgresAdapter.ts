import { quoteItemFromRow, quoteItemProductColumns } from './quoteItems';
import {
  assertInvoiceable,
  assertPayable,
  assertVoidable,
  invoiceEventPayload,
  invoiceFromRow,
  invoiceLineColumns,
  invoiceLineFromRow,
  invoicePaymentFromRow,
  quoteForInvoice,
  statusAfterPayment,
  type CreatedInvoice,
  type Invoice,
  type InvoiceDetail,
  type InvoiceListFilter,
  type NewInvoice,
  type NewInvoicePayment,
  type RecordedInvoicePayment,
} from './invoices';
import {
  PLAN_SELECT,
  SUBSCRIPTION_SELECT,
  planBenefitRestore,
  planFromRow,
  sumClaimed,
  subscriptionEventPayload,
  subscriptionFromRow,
  type BenefitRestoreResult,
  type BenefitUse,
  type CreditRefundRoom,
  type MembershipPlan,
  type NewMembershipPlan,
  type NewSubscription,
  type RenewedSubscription,
  type Subscription,
  type SubscriptionCard,
  type SubscriptionFilter,
  type SubscriptionRenewal,
  type SubscriptionStatusChange,
} from './memberships';
import { buildArAging, openInvoiceFromRow, type ArAging } from './arAging';
import {
  journalFactsSql,
  mappingFromRow,
  syncFromRow,
  type AccountMapping,
  type AccountingSync,
  type AccountingConnection,
  CONNECTION_COLUMNS,
  connectionFromRow,
  type JournalFact,
  type JournalFactKind,
} from './accounting';
import {
  ORDER_GROUP_SQL,
  TENDER_GROUP_SQL,
  TENDER_TYPE_COLUMNS,
  tenderTypeFromRow,
  tenderTypePatchColumns,
  type NewTenderType,
  type TenderTotal,
  type TenderType,
  type TenderTypeDeletion,
  type TenderTypePatch,
} from './tenderTypes';
import {
  assertAction,
  assertEditable,
  planReceive,
  purchaseOrderEventPayload,
  purchaseOrderFromRow,
  PO_LINES_SELECT,
  lastVendorsFromRows,
  marginRowFromRow,
  purchaseOrderLineFromRow,
  resolveLineVariant,
  vendorFromRow,
  withLines,
  type LastPoVendor,
  type NewPurchaseOrder,
  type NewPurchaseOrderLine,
  type NewVendor,
  type PoAction,
  type PurchaseOrder,
  type PurchaseOrderDetail,
  type PurchaseOrderFilter,
  type PurchaseOrderPatch,
  type ReceiveLine,
  type ReceivedPurchaseOrder,
  type Vendor,
} from './purchaseOrders';
import { Pool, type PoolClient } from 'pg';
import { orgScopedPool, type OrgScopedPool } from './orgScopedPool';
import { currentOrgId } from '../../services/orgContext';
import logger from '../../utils/logger';
import { escapeLike } from './like';
import {
  LOYALTY_PROGRAM_SELECT,
  loyaltyEventFor,
  loyaltyEventPayload,
  planLoyaltyChange,
  toLoyaltyAccount,
  toLoyaltyOrderTxn,
  toLoyaltyProgram,
  type LoyaltyAccount,
  type LoyaltyBalance,
  type LoyaltyOrderTxn,
  type LoyaltyPointsChange,
  type LoyaltyProgram,
  type LoyaltyProgramInput,
} from './loyaltyLedger';
import { DONATION_LINE_ID, lineKind } from './donations';
import {
  campaignFromRow,
  totalsFromRows,
  CAMPAIGN_NAME_TAKEN,
  UNKNOWN_CAMPAIGN,
  type Campaign,
  type CampaignTotals,
  type NewCampaign,
} from './campaigns';
import { normalizeVariantOptions, type VariantOptionInput, type VariantOptionRow } from './variantOptions';
import { AppError, ConflictError, DatabaseError, NotFoundError, ValidationError } from '../../utils/errors';
import {
  GIFT_CARD_LINE_ID,
  allocateRefund,
  assertCovers,
  assertPositiveCents,
  assertSpendable,
  giftCardEventPayload,
  type GiftCard,
  type GiftCardLedgerEntry,
  type GiftCardLiabilityCents,
  liabilityFromSums,
  type GiftCardLedgerKind,
  type GiftCardRedemption,
  type GiftCardRef,
  type NewGiftCard,
} from './giftCardLedger';
import { entriesWithBreaks, type NewTimeEntry, type TimeEntry, type TimeEntryEditInput, type TimeEntryFilter } from './timeClock';
import {
  DbRow,
  asRows,
  type TaxJurisdiction,
  type TaxRate,
  type TaxRateInput,
  type TaxClass,
  type TaxClassInput,
  type ModifierGroup,
  type ModifierGroupInput,
  type ModifierOption,
  type ModifierOptionInput,
  type ProductModifierGroup,
  type ProductModifierBinding,
  type OrderItemModifier,
  buildModifierGroups,
  buildProductModifierGroups,
  mapModifierOption,
  mapOrderItemModifierRow,
  mapInboundOrderFields,
  isDuplicateExternalOrder,
  isDuplicateIdempotencyKey,
  statusChangedPayload,
  CANCELLABLE_STATUSES,
  CANCEL_CLAIM_STALE_MS,
  type CancelRefund,
  type PickupSearch,
  type PickupPaymentInput,
  DUPLICATE_EXTERNAL_ORDER,
  DUPLICATE_IDEMPOTENCY_KEY,
  centsToDollars,
  centsToDollarsOrNull,
  mapRefundTransactionRow,
  toCentsOrNull,
  openPriceFields,
  type QuickKey,
  mapMessageLogRow,
  mapMessageTemplateRow,
  type MessageTemplateRow,
  type MessageLogEntry,
  type PaymentAttempt,
  type PaymentAttemptCreate,
  type PaymentAttemptUpdate,
  type OrderTaxLineInput,
} from './types';
import { toCents } from '../../services/pricing';
import { withOrderCreatedData } from '../../services/outbox';
import { boundsForZone, paddedBounds, zoneRangeSql, postgresTs } from './localDayRange';
import { bucketOrdersByLocalDay, bucketOrdersByLocalHour, effectiveZone } from './timezoneBucketing';
import type {
  DeliveryMark,
  WebhookDeliveryRow,
  WebhookSubscription,
} from '../../services/webhookDelivery';
import type {
  AuditLogQuery,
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
  SalesTotals,
  MarginRow,
  TopProduct,
} from './reports.types';

export interface PostgresConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  ssl?: boolean;
}

export interface TerminalTransactionCreate {
  amount: number;
  currency: string;
  provider: string;
  chargeId: string;
  status: string;
  readerId?: string;
  startedAt: number;
}

export interface TerminalTransactionUpdate {
  status?: string;
  authCode?: string;
  errorMessage?: string;
  orderId?: string;
  durationMs?: number;
}

/**
 * Turn an `order_items` row into the camelCase DTO the API publishes.
 *
 * Shared by every path that returns order lines. It was previously inlined at
 * each read site and omitted entirely on create, which meant a completed sale
 * responded with raw snake_case columns while a subsequent read of the same
 * order came back camelCase - the client saw `undefined` for every line total
 * on the response it got immediately after checkout.
 *
 * DECIMAL columns arrive from `pg` as strings; the numeric fields are parsed
 * here so callers never have to.
 */
export function mapOrderItemRow(item: DbRow): DbRow {
  return {
    id: item.id,
    orderId: item.order_id,
    productId: item.product_id,
    kind: lineKind(item.product_id),
    variantId: item.variant_id,
    nameSnapshot: item.name_snapshot,
    size: item.size,
    color: item.color,
    quantity: item.quantity,
    unitPrice: centsToDollars(item.unit_price_cents),
    lineDiscount: centsToDollars(item.line_discount_cents),
    lineTotal: centsToDollars(item.line_total_cents),
    notes: item.notes,
    // Null on lines sold before the tax snapshot existed; refunds fall back to apportioning.
    taxCents: item.tax_cents === null || item.tax_cents === undefined ? null : Number(item.tax_cents),
    taxDetail: parseCartSnapshot(item.tax_detail),
  };
}

/** Turn an `orders` row into the camelCase DTO the API publishes. */
export function mapOrderRow(order: DbRow): DbRow {
  return {
    id: order.id,
    createdAt: new Date(order.created_at as string).getTime(),
    subtotal: centsToDollars(order.subtotal_cents),
    discountTotal: centsToDollars(order.discount_total_cents),
    taxTotal: centsToDollars(order.tax_total_cents),
    total: centsToDollars(order.total_cents),
    tip: centsToDollars(order.tip_cents ?? 0),
    tipCents: Number(order.tip_cents ?? 0),
    giftCardSoldCents: Number(order.gift_card_sold_cents ?? 0),
    donationCents: Number(order.donation_cents ?? 0),
    campaignId: order.campaign_id ?? null,
    paymentMethod: order.payment_method,
    customerEmail: order.customer_email,
    customerPhone: order.customer_phone,
    cardTransactionId: order.card_transaction_id ?? null,
    cardReceipt: parseCartSnapshot(order.card_receipt),
    cardAuthCode: order.card_auth_code ?? null,
    // Null on card and other tenders, and on orders predating the columns.
    amountTendered: centsToDollarsOrNull(order.amount_tendered_cents),
    changeGiven: centsToDollarsOrNull(order.change_given_cents),
    registerId: order.register_id ?? null,
    cashierUserId: order.cashier_user_id ?? null,
    // Present only where the read joined them; a receipt prints these, a list
    // does not need them.
    registerDisplayCode: order.register_display_code ?? null,
    cashierName: order.cashier_name ?? null,
    drawerSessionId: order.drawer_session_id ?? null,
    overrideByUserId: order.override_by_user_id ?? null,
    taxExemptCertificate: order.tax_exempt_certificate ?? null,
    taxExemptReason: order.tax_exempt_reason ?? null,
    ...mapInboundOrderFields(order),
  };
}

/** One `order_tax_lines` row as the API publishes it, in dollars. */
export function mapOrderTaxLineRow(row: DbRow): DbRow {
  return {
    name: row.name,
    rateBps: Number(row.rate_bps),
    taxableAmount: centsToDollars(row.taxable_cents),
    taxAmount: centsToDollars(row.tax_cents),
  };
}


/** Turn a `store_credits` row into the camelCase DTO the API publishes. */
export function mapStoreCreditRow(row: DbRow): DbRow {
  return {
    id: row.id,
    customerId: row.customer_id,
    customerEmail: row.customer_email,
    returnId: row.return_id,
    code: row.code,
    originalAmount: centsToDollars(row.original_amount_cents),
    remainingAmount: centsToDollars(row.remaining_amount_cents),
    status: row.status,
    expiresAt: row.expires_at ? new Date(row.expires_at as string).getTime() : null,
    createdAt: new Date(row.created_at as string).getTime(),
    usedAt: row.used_at ? new Date(row.used_at as string).getTime() : null,
    usedOrderId: row.used_order_id,
  };
}


/** Turn a `cash_drawer_sessions` row into the camelCase DTO the API publishes. */
export function mapDrawerSessionRow(row: DbRow): DbRow {
  return {
    id: row.id,
    registerId: row.register_id ?? null,
    // Only populated when the query joins `registers`; a bare row read (e.g.
    // right after INSERT/UPDATE) leaves these null rather than stale.
    registerName: row.register_name ?? null,
    registerDisplayCode: row.register_display_code ?? null,
    openedBy: row.opened_by,
    openedByName: row.opened_by_name ?? null,
    closedBy: row.closed_by,
    closedByName: row.closed_by_name ?? null,
    openedAt: new Date(row.opened_at as string).getTime(),
    closedAt: row.closed_at ? new Date(row.closed_at as string).getTime() : null,
    openingFloat: centsToDollarsOrNull(row.opening_float_cents),
    expectedCash: centsToDollarsOrNull(row.expected_cash_cents),
    countedCash: centsToDollarsOrNull(row.counted_cash_cents),
    variance: centsToDollarsOrNull(row.variance_cents),
    notes: row.notes ?? null,
    status: row.status,
  };
}


/** Turn a `payments` row into the camelCase DTO the API publishes. */
export function mapPaymentRow(row: DbRow): DbRow {
  return {
    id: row.id,
    orderId: row.order_id,
    method: row.method,
    amount: centsToDollars(row.amount_cents),
    reference: row.reference ?? null,
    createdAt: new Date(row.created_at as string).getTime(),
    registerId: row.register_id ?? null,
    tenderTypeId: row.tender_type_id ?? null,
    tenderName: row.tender_name ?? null,
  };
}


/** Upsert each option's type (per product) and the variant's value for it. */
async function writeVariantOptions(
  q: { query: Pool['query'] },
  productId: string,
  variantId: string,
  options: VariantOptionInput[]
): Promise<void> {
  for (const option of options) {
    const type = await q.query(
      `INSERT INTO variant_option_types (product_id, name, sort_order)
       VALUES ($1, $2, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM variant_option_types WHERE product_id = $1))
       ON CONFLICT (product_id, name) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [productId, option.type]
    );
    await q.query(
      `INSERT INTO variant_option_values (variant_id, type_id, value) VALUES ($1, $2, $3)
       ON CONFLICT (variant_id, type_id) DO UPDATE SET value = EXCLUDED.value`,
      [variantId, type.rows[0].id, option.value]
    );
  }
}

async function readVariantOptions(q: { query: Pool['query'] }, variantId: string): Promise<VariantOptionRow[]> {
  const result = await q.query(
    `SELECT t.name AS type, ov.value, t.sort_order AS "sortOrder"
     FROM variant_option_values ov JOIN variant_option_types t ON t.id = ov.type_id
     WHERE ov.variant_id = $1 ORDER BY t.sort_order, t.name`,
    [variantId]
  );
  return result.rows as VariantOptionRow[];
}

/** Turn a `product_variants` row into the camelCase DTO the API publishes. */
export function mapVariantRow(row: DbRow, options: VariantOptionRow[] = []): DbRow {
  return {
    id: row.id,
    size: row.size,
    color: row.color,
    options,
    priceOverride: centsToDollarsOrNull(row.price_override_cents),
    priceDelta: centsToDollarsOrNull(row.price_delta_cents),
    sku: row.sku,
    barcode: row.barcode,
    stock: row.stock,
    enabled: row.enabled,
    // Null means "use the store default", so a shop can change its mind about
    // what counts as low without editing every variant it owns.
    lowStockThreshold: row.low_stock_threshold ?? null,
  };
}

/** Turn a `locations` row into the camelCase DTO the API publishes. */
function mapLocation(row: DbRow): DbRow {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    name: row.name,
    slug: row.slug,
    address: row.address ?? null,
    city: row.city ?? null,
    state: row.state ?? null,
    zip: row.zip ?? null,
    timezone: row.timezone ?? null,
    status: row.status,
    createdAt: new Date(row.created_at as string).getTime(),
    updatedAt: new Date(row.updated_at as string).getTime(),
  };
}

/**
 * Turn a `registers` row into the camelCase DTO the API publishes.
 *
 * The five flag columns are coerced through `Boolean(...)` even though `pg`
 * already parses them as native booleans: it keeps this mapper's output
 * identical in shape to the SQLite adapter's, whose columns are `0`/`1` and
 * need the coercion to avoid serializing differently per environment.
 */
function mapRegister(row: DbRow): DbRow {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    locationId: String(row.location_id),
    name: row.name,
    registerNumber: Number(row.register_number),
    displayCode: row.display_code,
    placement: row.placement ?? null,
    type: row.type,
    hasCashDrawer: Boolean(row.has_cash_drawer),
    acceptsCash: Boolean(row.accepts_cash),
    canRefund: Boolean(row.can_refund),
    allowOpenPrice: Boolean(row.allow_open_price),
    defaultCampaignId: row.default_campaign_id ?? null,
    canOpenDrawerNoSale: Boolean(row.can_open_drawer_no_sale),
    requireSignIn: Boolean(row.require_sign_in),
    idleLockSeconds: Number(row.idle_lock_seconds),
    terminalProvider: row.terminal_provider ?? null,
    terminalDeviceId: row.terminal_device_id ?? null,
    status: row.status,
    lastSeenAt: row.last_seen_at == null ? null : new Date(row.last_seen_at as string).getTime(),
    createdAt: new Date(row.created_at as string).getTime(),
    updatedAt: new Date(row.updated_at as string).getTime(),
  };
}

/**
 * Turn a `register_credentials` row into the camelCase DTO the service layer
 * consumes. Includes the hash columns — this is an internal shape used only
 * by `services/registerEnrolment.ts` for its own `bcrypt.compare` calls,
 * never returned directly by a route.
 */
export function mapRegisterCredential(row: DbRow): DbRow {
  return {
    id: String(row.id),
    registerId: String(row.register_id),
    pairingCodePrefix: row.pairing_code_prefix,
    pairingCodeHash: row.pairing_code_hash,
    pairingExpiresAt: new Date(row.pairing_expires_at as string).getTime(),
    tokenPrefix: row.token_prefix ?? null,
    tokenHash: row.token_hash ?? null,
    enrolledAt: row.enrolled_at == null ? null : new Date(row.enrolled_at as string).getTime(),
    lastUsedAt: row.last_used_at == null ? null : new Date(row.last_used_at as string).getTime(),
    revokedAt: row.revoked_at == null ? null : new Date(row.revoked_at as string).getTime(),
    revokedBy: row.revoked_by ?? null,
    revokeReason: row.revoke_reason ?? null,
    createdBy: row.created_by ?? null,
    createdAt: new Date(row.created_at as string).getTime(),
  };
}

/** A `display_states` row. */
function mapDisplayState(row: DbRow): DbRow {
  return {
    registerId: String(row.register_id),
    orgId: String(row.org_id),
    version: Number(row.version),
    snapshot: row.snapshot,
    baseCents: Number(row.base_cents),
    choice: row.choice ?? null,
    updatedAt: Number(row.updated_at),
  };
}

/** A `customer_displays` row; the hashes stay in it for the service's bcrypt compare and never reach a route. */
/** An `api_keys` row as `authenticate` checks it; the hash is for its bcrypt compare and never reaches a route. */
export function mapApiKeyForAuth(k: DbRow): DbRow {
  return {
    id: k.id,
    name: k.name,
    keyPrefix: k.key_prefix,
    keyHash: k.key_hash,
    scopes: k.scopes || ['read'],
    rateLimit: k.rate_limit,
    isActive: k.is_active,
    expiresAt: k.expires_at ? new Date(k.expires_at as string).getTime() : null,
  };
}

export function mapCustomerDisplay(row: DbRow): DbRow {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    registerId: String(row.register_id),
    isTouch: Boolean(row.is_touch),
    pairingCodeHash: row.pairing_code_hash,
    pairingExpiresAt: new Date(row.pairing_expires_at as string).getTime(),
    tokenHash: row.token_hash ?? null,
    enrolledAt: row.enrolled_at == null ? null : new Date(row.enrolled_at as string).getTime(),
    createdBy: row.created_by ?? null,
    createdAt: new Date(row.created_at as string).getTime(),
    revokedAt: row.revoked_at == null ? null : new Date(row.revoked_at as string).getTime(),
  };
}

/**
 * Turn a `users` row into the camelCase shape `services/pins.ts` and
 * `services/registerShifts.ts` need. Includes `pinHash` — like
 * `mapRegisterCredential` above, this is an internal shape for the service
 * layer's own `bcrypt.compare` calls, and must never be returned directly by
 * a route.
 */
function mapUserPin(row: DbRow): DbRow {
  return {
    id: String(row.id),
    email: row.email,
    name: row.name,
    status: row.status,
    orgId: row.org_id ?? null,
    identityId: row.identity_id ?? null,
    pinHash: row.pin_hash ?? null,
    pinSetAt: row.pin_set_at == null ? null : new Date(row.pin_set_at as string).getTime(),
    pinFailedCount: Number(row.pin_failed_count ?? 0),
    pinLockedUntil: row.pin_locked_until == null ? null : new Date(row.pin_locked_until as string).getTime(),
    canOverride: Boolean(row.can_override),
    lastLoginAt: row.last_login_at == null ? null : new Date(row.last_login_at as string).getTime(),
    createdAt: new Date(row.created_at as string).getTime(),
  };
}

/** Turn a `register_shifts` row into the camelCase DTO routes and services consume. */
function mapRegisterShift(row: DbRow): DbRow {
  return {
    id: String(row.id),
    registerId: String(row.register_id),
    userId: String(row.user_id),
    // Cashier an admin was standing in for — see migration 020. NULL on every
    // ordinary shift; never the attributed identity, see `userId` above.
    emulatedUserId: row.emulated_user_id == null ? null : String(row.emulated_user_id),
    startedAt: new Date(row.started_at as string).getTime(),
    lastActivityAt: new Date(row.last_activity_at as string).getTime(),
    endedAt: row.ended_at == null ? null : new Date(row.ended_at as string).getTime(),
    endReason: row.end_reason ?? null,
    createdAt: new Date(row.created_at as string).getTime(),
  };
}

/**
 * A shift row for the admin shift log, with the names joined in.
 *
 * Separate from {@link mapRegisterShift} because that one is the till's
 * internal shape — the shift the register is standing on — and carries no
 * display fields. This is the reporting shape: a table of raw UUIDs cannot
 * answer "who was on this till", which is the only reason the log exists.
 */
function mapRegisterShiftSummary(row: DbRow): DbRow {
  return {
    ...mapRegisterShift(row),
    cashierName: row.cashier_name ?? null,
    cashierEmail: row.cashier_email ?? null,
    emulatedUserName: row.emulated_user_name ?? null,
    registerName: row.register_name ?? null,
    registerDisplayCode: row.register_display_code ?? null,
    locationName: row.location_name ?? null,
  };
}

/**
 * Turn a `register_overrides` row into the camelCase shape
 * `services/registerOverrides.ts` needs. Includes `grantHash` — like
 * `mapRegisterCredential`, this is an internal shape for the service layer's
 * own `bcrypt.compare` calls, and must never be returned directly by a
 * route. The admin listing route (`GET /api/registers/overrides`) selects
 * its own safe column list instead of using this mapper.
 */
function mapRegisterOverride(row: DbRow): DbRow {
  return {
    id: String(row.id),
    registerId: String(row.register_id),
    shiftId: row.shift_id == null ? null : String(row.shift_id),
    approverUserId: String(row.approver_user_id),
    requestedByUserId: row.requested_by_user_id == null ? null : String(row.requested_by_user_id),
    action: row.action,
    grantPrefix: row.grant_prefix,
    grantHash: row.grant_hash,
    expiresAt: new Date(row.expires_at as string).getTime(),
    consumedAt: row.consumed_at == null ? null : new Date(row.consumed_at as string).getTime(),
    entity: row.entity ?? null,
    entityId: row.entity_id ?? null,
    beforeValue: row.before_value ?? null,
    afterValue: row.after_value ?? null,
    reason: row.reason ?? null,
    createdAt: new Date(row.created_at as string).getTime(),
  };
}

/** The safe projection of a `register_overrides` row for the admin listing route — never `grant_hash`. */
function mapRegisterOverrideSummary(row: DbRow): DbRow {
  return {
    id: String(row.id),
    registerId: String(row.register_id),
    shiftId: row.shift_id == null ? null : String(row.shift_id),
    approverUserId: String(row.approver_user_id),
    requestedByUserId: row.requested_by_user_id == null ? null : String(row.requested_by_user_id),
    action: row.action,
    grantPrefix: row.grant_prefix,
    expiresAt: new Date(row.expires_at as string).getTime(),
    consumedAt: row.consumed_at == null ? null : new Date(row.consumed_at as string).getTime(),
    entity: row.entity ?? null,
    entityId: row.entity_id ?? null,
    beforeValue: row.before_value ?? null,
    afterValue: row.after_value ?? null,
    reason: row.reason ?? null,
    createdAt: new Date(row.created_at as string).getTime(),
    // Joined for display. This log exists to answer "who authorised what", and
    // a table of raw UUIDs cannot answer it.
    approverName: row.approver_name ?? null,
    requestedByName: row.requested_by_name ?? null,
    registerDisplayCode: row.register_display_code ?? null,
  };
}

/**
 * Whether a Postgres error is "that text is not a valid value for this column
 * type" — in practice, a malformed id where a UUID was expected.
 *
 * SQLite stores ids as TEXT and simply matches nothing, so the two adapters
 * disagree about a bad id unless this is translated: Postgres raises 22P02 and
 * the route turns a user's typo into a 500 with a stack trace, where SQLite
 * quietly 404s. Treating it as "not found" makes the dialects behave alike and
 * keeps malformed input out of the error monitoring that should be reserved for
 * real faults.
 */
function isInvalidTextRepresentation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === '22P02';
}

const TAX_RATE_COLS = 'id, jurisdiction_id, name, rate_bps, active';
const TAX_CLASS_COLS = `c.id, c.name, c.kind,
  COALESCE((SELECT array_agg(rate_id::text) FROM tax_class_rates WHERE class_id = c.id), '{}') AS rate_ids`;

const MODIFIER_GROUP_COLS = 'id, name, default_min_selections, default_max_selections, default_is_required';
const MODIFIER_OPTION_COLS = 'id, group_id, name, price_delta_cents, sort_order, is_default, sold_out';

const toTaxJurisdiction = (r: DbRow): TaxJurisdiction => ({ id: r.id, name: r.name });

const toTaxRate = (r: DbRow): TaxRate => ({
  id: r.id,
  jurisdictionId: r.jurisdiction_id,
  name: r.name,
  rateBps: Number(r.rate_bps),
  active: r.active,
});

const toQuickKey = (r: DbRow): QuickKey => ({
  id: r.id,
  registerId: r.register_id ?? null,
  productId: r.product_id,
  position: Number(r.position),
});

const toTaxClass = (r: DbRow): TaxClass => ({ id: r.id, name: r.name, kind: r.kind, rateIds: r.rate_ids });

function isForeignKeyViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === '23503';
}

/** A bad jurisdiction or rate id is the caller's mistake (400); anything else is a fault. */
function taxWriteError(error: unknown, action: string): Error {
  if (isForeignKeyViolation(error) || isInvalidTextRepresentation(error)) {
    return new ValidationError('Unknown jurisdiction or rate');
  }
  logger.error(`Error trying to ${action}:`, error);
  return new DatabaseError(`Failed to ${action}`);
}

async function setTaxClassRates(
  q: { query: (text: string, values?: unknown[]) => Promise<unknown> },
  classId: string,
  rateIds: string[]
): Promise<void> {
  await q.query('DELETE FROM tax_class_rates WHERE class_id = $1', [classId]);
  await q.query('INSERT INTO tax_class_rates (class_id, rate_id) SELECT $1::uuid, unnest($2::uuid[]) ON CONFLICT DO NOTHING', [
    classId,
    rateIds,
  ]);
}

const WEBHOOK_SUB_COLS = `id, url, events, active, created_at, include_customer_contact,
  (secret_prev_enc IS NOT NULL AND secret_prev_expires_at > NOW()) AS rotating`;

function toWebhookSubscription(r: DbRow): WebhookSubscription {
  return {
    id: r.id,
    url: r.url,
    events: r.events,
    active: r.active,
    createdAt: new Date(r.created_at).getTime(),
    includeCustomerContact: r.include_customer_contact !== false,
    rotating: Boolean(r.rotating),
  };
}

/** Runs on the caller's client so the event commits or rolls back with the change. */
async function insertOutboxEvent(
  q: { query: (text: string, values?: unknown[]) => Promise<{ rows: DbRow[] }> },
  type: string,
  data: unknown
): Promise<void> {
  const ev = await q.query(
    `INSERT INTO outbox_events (event_type, payload) VALUES ($1, $2) RETURNING id, org_id`,
    [type, JSON.stringify(data)]
  );
  await q.query(
    `INSERT INTO webhook_deliveries (org_id, event_id, subscription_id)
     SELECT org_id, $1, id FROM webhook_subscriptions
     WHERE active AND org_id = $2 AND events ? $3`,
    [ev.rows[0].id, ev.rows[0].org_id, type]
  );
}

const PO_SELECT = `SELECT p.id, p.number, p.vendor_id, v.name AS vendor_name, p.status,
  p.expected_at::text AS expected_at, p.notes, p.created_at
  FROM purchase_orders p JOIN vendors v ON v.id = p.vendor_id`;

type PgQuery = Pick<PoolClient, 'query'>;

async function readPo(q: PgQuery, id: string, lock = false): Promise<PurchaseOrder | null> {
  const r = await q.query(`${PO_SELECT} WHERE p.id = $1${lock ? ' FOR UPDATE OF p' : ''}`, [id]);
  return r.rows[0] ? purchaseOrderFromRow(r.rows[0]) : null;
}

async function readPoDetail(q: PgQuery, po: PurchaseOrder): Promise<PurchaseOrderDetail> {
  const lines = await q.query(`${PO_LINES_SELECT} WHERE l.po_id = $1 ORDER BY l.position`, [po.id]);
  return withLines(po, lines.rows.map(purchaseOrderLineFromRow));
}

async function requireVendor(q: PgQuery, id: string): Promise<void> {
  const r = await q.query('SELECT 1 FROM vendors WHERE id = $1', [id]);
  if (r.rows.length === 0) throw new NotFoundError('Vendor');
}

async function insertPoLines(q: PgQuery, poId: string, lines: NewPurchaseOrderLine[]): Promise<void> {
  for (const [position, line] of lines.entries()) {
    const variants = await q.query('SELECT id FROM product_variants WHERE product_id = $1', [line.productId]);
    const variantId = resolveLineVariant(variants.rows.map((v) => v.id), line.variantId);
    await q.query(
      `INSERT INTO purchase_order_lines (org_id, po_id, position, product_id, variant_id, qty_ordered,
                                         unit_cost_cents, external_source, external_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [currentOrgId(), poId, position + 1, line.productId, variantId, line.qtyOrdered, line.unitCostCents,
        line.externalSource ?? null, line.externalId ?? null]
    );
  }
}

/** Dates are cast to text: node-pg would otherwise turn a DATE into a local-midnight JS Date. */
const INVOICE_SELECT = `SELECT i.id, i.number, i.customer_id, c.name AS customer_name, i.quote_id, i.status,
  i.issue_date::text AS issue_date, i.due_date::text AS due_date, i.subtotal_cents, i.tax_cents,
  i.total_cents, i.paid_cents, i.notes, i.created_at
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id`;

const GIFT_CARD_SELECT =`SELECT c.id, c.last4, c.status, c.expires_at, c.created_at,
  COALESCE((SELECT SUM(amount_cents) FROM gift_card_ledger WHERE gift_card_id = c.id), 0) AS balance_cents
  FROM gift_cards c`;

function toGiftCardRef(r: DbRow): GiftCardRef {
  return {
    id: r.id,
    last4: r.last4,
    status: r.status,
    expiresAt: r.expires_at === null ? null : new Date(r.expires_at).getTime(),
  };
}

function toGiftCard(r: DbRow): GiftCard {
  // SUM of a BIGINT comes back from node-pg as a string.
  return { ...toGiftCardRef(r), balanceCents: Number(r.balance_cents), createdAt: new Date(r.created_at).getTime() };
}

// The helpers below run on the caller's client, inside its transaction.

/** Takes the row lock; a concurrent writer on the same card waits here until we commit. */
async function lockGiftCard(client: PoolClient, id: string): Promise<GiftCardRef> {
  const r = await client.query('SELECT id, last4, status, expires_at FROM gift_cards WHERE id = $1 FOR UPDATE', [id]);
  if (r.rows.length === 0) throw new NotFoundError('Gift card');
  return toGiftCardRef(r.rows[0]);
}

/** Read after the lock, as its own statement, so it sees everything committed before the lock was granted. */
async function giftCardLedgerSum(client: PoolClient, id: string): Promise<number> {
  const r = await client.query('SELECT COALESCE(SUM(amount_cents), 0) AS balance FROM gift_card_ledger WHERE gift_card_id = $1', [id]);
  return Number(r.rows[0].balance);
}

async function insertGiftCardLedger(
  client: PoolClient,
  id: string,
  kind: GiftCardLedgerKind,
  amountCents: number,
  orderId: string | null,
  actorId: string | null
): Promise<void> {
  await client.query(
    'INSERT INTO gift_card_ledger (gift_card_id, kind, amount_cents, order_id, actor_id) VALUES ($1, $2, $3, $4, $5)',
    [id, kind, amountCents, orderId, actorId]
  );
}

async function readGiftCard(client: PoolClient, id: string): Promise<GiftCard> {
  return toGiftCard((await client.query(`${GIFT_CARD_SELECT} WHERE c.id = $1`, [id])).rows[0]);
}

/**
 * Posts one signed loyalty change on the caller's client, inside the caller's transaction: the account row is
 * locked, so a balance can never go below zero. A shortfall throws a 409 and rolls back whatever the caller was doing.
 */
async function applyLoyaltyPointsOnClient(client: PoolClient, change: LoyaltyPointsChange): Promise<LoyaltyBalance> {
  const programRow = await client.query(`${LOYALTY_PROGRAM_SELECT} WHERE is_active ORDER BY created_at LIMIT 1`);
  if (!programRow.rows[0]) throw new ConflictError('No loyalty program is set up', 'LOYALTY_NO_PROGRAM');
  const program = toLoyaltyProgram(programRow.rows[0]);
  // The customer id comes from the client, and foreign key checks bypass row-level security: read it
  // through RLS first, so another org's customer is "not found" rather than given an account here.
  const customer = await client.query('SELECT 1 FROM customers WHERE id = $1', [change.customerId]);
  if (customer.rows.length === 0) throw new NotFoundError('Customer');
  await client.query(
    'INSERT INTO customer_loyalty (customer_id, program_id) VALUES ($1, $2) ON CONFLICT (customer_id, program_id) DO NOTHING',
    [change.customerId, program.id]
  );
  const acct = await client.query(
    'SELECT id, current_points, lifetime_points FROM customer_loyalty WHERE customer_id = $1 AND program_id = $2 FOR UPDATE',
    [change.customerId, program.id]
  );
  const next = planLoyaltyChange(
    program,
    { points: Number(acct.rows[0].current_points), lifetimePoints: Number(acct.rows[0].lifetime_points) },
    change
  );
  await client.query(
    `UPDATE customer_loyalty SET current_points = $1, lifetime_points = $2,
       tier_achieved_at = CASE WHEN current_tier <> $3::varchar THEN CURRENT_TIMESTAMP ELSE tier_achieved_at END,
       current_tier = $3::varchar,
       last_earn_at = CASE WHEN $4::text = 'earn' THEN CURRENT_TIMESTAMP ELSE last_earn_at END,
       last_redeem_at = CASE WHEN $4::text = 'redeem' THEN CURRENT_TIMESTAMP ELSE last_redeem_at END,
       updated_at = CURRENT_TIMESTAMP
     WHERE id = $5`,
    [next.points, next.lifetimePoints, next.tier, change.type, acct.rows[0].id]
  );
  await client.query(
    `INSERT INTO loyalty_transactions (customer_loyalty_id, order_id, transaction_type, points, description,
       order_total_cents, discount_amount_cents, processed_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [acct.rows[0].id, change.orderId ?? null, change.type, change.points, change.description ?? null,
      change.orderTotalCents ?? null, change.discountCents ?? null, change.actorId ?? null]
  );
  const balance: LoyaltyBalance = { programId: program.id, points: next.points, lifetimePoints: next.lifetimePoints, tier: next.tier };
  const event = loyaltyEventFor(change.type);
  if (event) await insertOutboxEvent(client, event, loyaltyEventPayload(change, balance));
  return balance;
}

export class PostgresAdapter {
  /** Every statement through this pool runs as the current org; see orgScopedPool.ts. */
  private pool: OrgScopedPool;

  constructor(config: PostgresConfig) {
    const pool = new Pool({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
      password: config.password,
      ssl: config.ssl ? { rejectUnauthorized: false } : false,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 2000,
    });

    // Handle pool errors
    pool.on('error', (err) => {
      logger.error('Unexpected error on idle PostgreSQL client', err);
    });
    this.pool = orgScopedPool(pool);

    logger.info('PostgreSQL adapter initialized');
  }

  async testConnection(): Promise<boolean> {
    try {
      // Reads no table, so it needs no org: startup and the readiness probe run it outside any request.
      await this.pool.raw.query('SELECT NOW()');
      logger.info('PostgreSQL connection test successful');
      return true;
    } catch (error) {
      logger.error('PostgreSQL connection test failed:', error);
      return false;
    }
  }

  // User Operations
  async getUserByEmail(email: string): Promise<Record<string, unknown> | null> {
    try {
      const result = await this.pool.query(
        `SELECT u.*, 
                COALESCE(array_agg(r.id) FILTER (WHERE r.id IS NOT NULL), ARRAY[]::uuid[]) as role_ids,
                COALESCE(json_agg(json_build_object(
                  'id', r.id,
                  'name', r.name,
                  'system_role', r.system_role,
                  'permissions', r.permissions
                )) FILTER (WHERE r.id IS NOT NULL), '[]'::json) as roles
         FROM users u
         LEFT JOIN user_roles ur ON u.id = ur.user_id
         LEFT JOIN roles r ON ur.role_id = r.id
         WHERE u.email = $1
         GROUP BY u.id`,
        [email]
      );

      if (result.rows.length === 0) {
        return null;
      }

      const user = result.rows[0];
      
      // Parse roles - roles is now a JSON array
      let roles: unknown[] = [];
      if (user.roles) {
        try {
          const rolesArray = typeof user.roles === 'string' ? JSON.parse(user.roles) : user.roles;
          if (Array.isArray(rolesArray)) {
            roles = rolesArray.map((r: Record<string, unknown>) => ({
              id: r.id,
              name: r.name,
              systemRole: r.system_role,
              permissions: typeof r.permissions === 'string'
                ? JSON.parse(r.permissions)
                : r.permissions,
            }));
          }
        } catch (e) {
          logger.warn('Error parsing roles:', e);
          roles = [];
        }
      }

      return {
        id: user.id,
        email: user.email,
        passwordHash: user.password_hash,
        mustChangePassword: user.must_change_password === true,
        name: user.name,
        roleIds: user.role_ids || [],
        status: user.status,
        // The default org since migration 026 made the column NOT NULL with
        // that value as its DEFAULT. The `?? null` stays: it costs nothing, and
        // it is what keeps this identical to the SQLite adapter, where 026
        // could not be applied and the column is still nullable. `authenticate`
        // maps either answer to the same org.
        orgId: user.org_id ?? null,
        identityId: user.identity_id ?? null,
        // Lockout state (migration 025). Read on every sign-in by
        // `services/passwordLockout.ts`; without these two the service would
        // silently see `undefined` and never lock anything.
        passwordFailedCount: Number(user.password_failed_count ?? 0),
        passwordLockedUntil: user.password_locked_until
          ? new Date(user.password_locked_until).getTime()
          : null,
        lastLoginAt: user.last_login_at ? new Date(user.last_login_at).getTime() : undefined,
        createdAt: new Date(user.created_at).getTime(),
        roles: roles,
      };
    } catch (error) {
      logger.error('Error getting user by email:', error);
      throw new DatabaseError('Failed to get user');
    }
  }

  async updateUserLastLogin(userId: string): Promise<void> {
    try {
      await this.pool.query(
        'UPDATE users SET last_login_at = CURRENT_TIMESTAMP WHERE id = $1',
        [userId]
      );
    } catch (error) {
      logger.error('Error updating user last login:', error);
      throw new DatabaseError('Failed to update user');
    }
  }

  // Product Operations

  /**
   * The catalog, optionally searched, filtered, and paged.
   *
   * `limit` is opt-in and there is deliberately **no default cap**. Quietly
   * capping this would drop products off the end of the register with no
   * indication — the page shows what it was given, so the failure looks like a
   * missing product rather than a truncated response. A default belongs with a
   * register that pages, not before it.
   *
   * Search covers name, barcode, and variant SKU/barcode, case-insensitively,
   * because those are the three things someone types when hunting for an item.
   */
  async getAllProducts(query: {
    q?: string;
    category?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<{ products: DbRow[]; total: number }> {
    try {
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (query.q) {
        params.push(`%${escapeLike(query.q)}%`);
        const like = `$${params.length}`;
        // EXISTS rather than a join condition: a match on one variant's SKU
        // should return the product with *all* its variants, not just that one.
        conditions.push(`(
          p.name ILIKE ${like}
          OR p.barcode ILIKE ${like}
          OR EXISTS (
            SELECT 1 FROM product_variants v
            WHERE v.product_id = p.id AND (v.sku ILIKE ${like} OR v.barcode ILIKE ${like})
          )
        )`);
      }

      if (query.category) {
        params.push(query.category);
        conditions.push(`p.category = $${params.length}`);
      }

      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const countResult = await this.pool.query(
        `SELECT COUNT(*)::int AS total FROM products p ${where}`,
        params
      );

      let paging = '';
      if (query.limit != null) {
        params.push(query.limit);
        paging += ` LIMIT $${params.length}`;
      }
      if (query.offset != null) {
        params.push(query.offset);
        paging += ` OFFSET $${params.length}`;
      }

      const result = await this.pool.query(
        `SELECT p.*, 
                json_agg(
                  json_build_object(
                    'id', pv.id,
                    'size', pv.size,
                    'color', pv.color,
                    'priceOverride', pv.price_override_cents / 100.0,
                    'priceDelta', pv.price_delta_cents / 100.0,
                    'sku', pv.sku,
                    'barcode', pv.barcode,
                    'stock', pv.stock,
                    'enabled', pv.enabled,
                    'lowStockThreshold', pv.low_stock_threshold,
                    'options', (
                      SELECT COALESCE(json_agg(json_build_object(
                               'type', t.name, 'value', ov.value, 'sortOrder', t.sort_order)
                             ORDER BY t.sort_order, t.name), '[]'::json)
                      FROM variant_option_values ov
                      JOIN variant_option_types t ON t.id = ov.type_id
                      WHERE ov.variant_id = pv.id
                    )
                  )
                  -- Deterministic, because json_agg has no inherent order and
                  -- an UPDATE moves a row in the heap: without this a product's
                  -- variants silently reorder between page loads, and again
                  -- after any stock edit. Ordered by what a person reads -
                  -- size, then colour - with sku as the tiebreak so two
                  -- otherwise-identical variants still sort stably.
                  ORDER BY pv.size, pv.color, pv.sku
                ) FILTER (WHERE pv.id IS NOT NULL) as variants,
                EXISTS (
                  SELECT 1 FROM product_modifier_groups b JOIN modifier_groups g ON g.id = b.group_id
                  WHERE b.product_id = p.id AND g.deleted_at IS NULL
                ) AS has_modifiers
         FROM products p
         LEFT JOIN product_variants pv ON p.id = pv.product_id
         ${where}
         GROUP BY p.id
         ORDER BY p.name ASC${paging}`,
        params
      );

      const products = result.rows.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        category: row.category,
        basePrice: centsToDollars(row.base_price_cents),
        image: row.image,
        barcode: row.barcode,
        taxClassId: row.tax_class_id ?? null,
        soldOut: row.sold_out === true,
        ...openPriceFields(row),
        hasModifiers: row.has_modifiers === true,
        variants: row.variants || [],
        createdAt: new Date(row.created_at).getTime(),
        updatedAt: new Date(row.updated_at).getTime(),
      }));

      return { products, total: countResult.rows[0].total };
    } catch (error) {
      logger.error('Error getting all products:', error);
      throw new DatabaseError('Failed to get products');
    }
  }

  async getProductById(id: string): Promise<Record<string, unknown> | null> {
    try {
      const result = await this.pool.query(
        `SELECT p.*, 
                json_agg(
                  json_build_object(
                    'id', pv.id,
                    'size', pv.size,
                    'color', pv.color,
                    'priceOverride', pv.price_override_cents / 100.0,
                    'priceDelta', pv.price_delta_cents / 100.0,
                    'sku', pv.sku,
                    'barcode', pv.barcode,
                    'stock', pv.stock,
                    'enabled', pv.enabled,
                    'lowStockThreshold', pv.low_stock_threshold,
                    'options', (
                      SELECT COALESCE(json_agg(json_build_object(
                               'type', t.name, 'value', ov.value, 'sortOrder', t.sort_order)
                             ORDER BY t.sort_order, t.name), '[]'::json)
                      FROM variant_option_values ov
                      JOIN variant_option_types t ON t.id = ov.type_id
                      WHERE ov.variant_id = pv.id
                    )
                  )
                  -- Deterministic, because json_agg has no inherent order and
                  -- an UPDATE moves a row in the heap: without this a product's
                  -- variants silently reorder between page loads, and again
                  -- after any stock edit. Ordered by what a person reads -
                  -- size, then colour - with sku as the tiebreak so two
                  -- otherwise-identical variants still sort stably.
                  ORDER BY pv.size, pv.color, pv.sku
                ) FILTER (WHERE pv.id IS NOT NULL) as variants
         FROM products p
         LEFT JOIN product_variants pv ON p.id = pv.product_id
         WHERE p.id = $1
         GROUP BY p.id`,
        [id]
      );

      if (result.rows.length === 0) {
        return null;
      }

      const row = result.rows[0];
      return {
        id: row.id,
        name: row.name,
        description: row.description,
        category: row.category,
        basePrice: centsToDollars(row.base_price_cents),
        image: row.image,
        barcode: row.barcode,
        taxClassId: row.tax_class_id ?? null,
        soldOut: row.sold_out === true,
        modifierGroups: await this.listProductModifierGroups(id),
        ...openPriceFields(row),
        variants: row.variants || [],
        createdAt: new Date(row.created_at).getTime(),
        updatedAt: new Date(row.updated_at).getTime(),
      };
    } catch (error) {
      logger.error('Error getting product by ID:', error);
      throw new DatabaseError('Failed to get product');
    }
  }

  async createProduct(product: Record<string, unknown>): Promise<Record<string, unknown>> {
    const client = await this.pool.connect();
    
    try {
      await client.query('BEGIN');

      // Insert product
      const productResult = await client.query(
        `INSERT INTO products (name, description, category, base_price_cents, image, barcode, tax_class_id,
                               open_price, open_price_min_cents, open_price_max_cents)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [
          product.name,
          product.description,
          product.category,
          toCents(Number(product.basePrice)),
          product.image,
          product.barcode,
          product.taxClassId ?? null,
          product.openPrice === true,
          product.openPriceMinCents ?? null,
          product.openPriceMaxCents ?? null,
        ]
      );

      const newProduct = productResult.rows[0];

      // Insert variants if provided
      const variants = [];
      if (Array.isArray(product.variants) && product.variants.length > 0) {
        for (const variant of product.variants) {
          const normalized = normalizeVariantOptions(variant);
          const variantResult = await client.query(
            `INSERT INTO product_variants 
             (product_id, size, color, price_override_cents, price_delta_cents, sku, barcode, stock, enabled)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING *`,
            [
              newProduct.id,
              normalized.size,
              normalized.color,
              toCentsOrNull(variant.priceOverride),
              toCentsOrNull(variant.priceDelta),
              variant.sku,
              variant.barcode,
              variant.stock || 0,
              variant.enabled !== false,
            ]
          );
          const created = variantResult.rows[0];
          await writeVariantOptions(client, newProduct.id, created.id, normalized.options);
          variants.push(mapVariantRow(created, await readVariantOptions(client, created.id)));
        }
      }

      await client.query('COMMIT');

      return {
        id: newProduct.id,
        name: newProduct.name,
        description: newProduct.description,
        category: newProduct.category,
        basePrice: centsToDollars(newProduct.base_price_cents),
        image: newProduct.image,
        barcode: newProduct.barcode,
        taxClassId: newProduct.tax_class_id ?? null,
        ...openPriceFields(newProduct),
        variants,
        createdAt: new Date(newProduct.created_at).getTime(),
        updatedAt: new Date(newProduct.updated_at).getTime(),
      };
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error creating product:', error);
      throw new DatabaseError('Failed to create product');
    } finally {
      client.release();
    }
  }

  async updateProduct(id: string, product: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    try {
      // COALESCE, not bare assignment: every field on the update schema is
      // optional, so a caller changing only the price sends nothing else. Writing
      // the parameters straight through set those columns to NULL - erasing the
      // description, category, image, and barcode of any product updated in part,
      // and failing outright on `name`, which is NOT NULL.
      const result = await this.pool.query(
        `UPDATE products 
         SET name = COALESCE($1, name),
             description = COALESCE($2, description),
             category = COALESCE($3, category),
             base_price_cents = COALESCE($4, base_price_cents),
             image = COALESCE($5, image),
             barcode = COALESCE($6, barcode),
             tax_class_id = CASE WHEN $7::boolean THEN $8::uuid ELSE tax_class_id END,
             open_price = COALESCE($9::boolean, open_price),
             open_price_min_cents = CASE WHEN $10::boolean THEN $11::bigint ELSE open_price_min_cents END,
             open_price_max_cents = CASE WHEN $12::boolean THEN $13::bigint ELSE open_price_max_cents END,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $14
         RETURNING *`,
        [
          product.name ?? null,
          product.description ?? null,
          product.category ?? null,
          toCentsOrNull(product.basePrice),
          product.image ?? null,
          product.barcode ?? null,
          'taxClassId' in product,
          product.taxClassId ?? null,
          product.openPrice ?? null,
          'openPriceMinCents' in product,
          product.openPriceMinCents ?? null,
          'openPriceMaxCents' in product,
          product.openPriceMaxCents ?? null,
          id,
        ]
      );

      if (result.rows.length === 0) {
        return null;
      }

      const row = result.rows[0];
      return {
        id: row.id,
        name: row.name,
        description: row.description,
        category: row.category,
        basePrice: centsToDollars(row.base_price_cents),
        image: row.image,
        barcode: row.barcode,
        taxClassId: row.tax_class_id ?? null,
        ...openPriceFields(row),
        createdAt: new Date(row.created_at).getTime(),
        updatedAt: new Date(row.updated_at).getTime(),
      };
    } catch (error) {
      logger.error('Error updating product:', error);
      throw new DatabaseError('Failed to update product');
    }
  }

  async deleteProduct(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        'DELETE FROM products WHERE id = $1',
        [id]
      );
      return result.rowCount ? result.rowCount > 0 : false;
    } catch (error) {
      logger.error('Error deleting product:', error);
      throw new DatabaseError('Failed to delete product');
    }
  }

  // Outbox Operations

  async enqueueOutboxEvent(type: string, data: unknown): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await insertOutboxEvent(client, type, data);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error enqueueing outbox event:', error);
      throw new DatabaseError('Failed to enqueue event');
    } finally {
      client.release();
    }
  }

  /** Whether the subscription behind a delivery gets customer email and phone. Unknown delivery: no. */
  async getDeliveryContactScope(deliveryId: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        `SELECT s.include_customer_contact FROM webhook_deliveries d
         JOIN webhook_subscriptions s ON s.id = d.subscription_id WHERE d.id = $1::uuid`,
        [deliveryId]
      );
      return result.rows[0] ? result.rows[0].include_customer_contact !== false : false;
    } catch (error) {
      logger.error('Error reading webhook data scope:', error);
      throw new DatabaseError('Failed to read webhook data scope');
    }
  }

  async markDelivery(id: string, mark: DeliveryMark): Promise<void> {
    try {
      await this.pool.query(
        `UPDATE webhook_deliveries
         SET status = $2, attempts = $3, next_attempt_at = to_timestamp($4::double precision / 1000),
             last_status_code = $5, last_error = $6
         WHERE id = $1`,
        [id, mark.status, mark.attempts, mark.nextAttemptAt, mark.lastStatusCode, mark.lastError]
      );
    } catch (error) {
      logger.error('Error marking webhook delivery:', error);
      throw new DatabaseError('Failed to update webhook delivery');
    }
  }

  // Tax engine: jurisdictions, rates, classes
  async listTaxJurisdictions(): Promise<TaxJurisdiction[]> {
    try {
      const result = await this.pool.query('SELECT id, name FROM tax_jurisdictions ORDER BY name');
      return result.rows.map(toTaxJurisdiction);
    } catch (error) {
      logger.error('Error listing tax jurisdictions:', error);
      throw new DatabaseError('Failed to list tax jurisdictions');
    }
  }

  async createTaxJurisdiction(name: string): Promise<TaxJurisdiction> {
    try {
      const result = await this.pool.query('INSERT INTO tax_jurisdictions (name) VALUES ($1) RETURNING id, name', [name]);
      return toTaxJurisdiction(result.rows[0]);
    } catch (error) {
      logger.error('Error creating tax jurisdiction:', error);
      throw new DatabaseError('Failed to create tax jurisdiction');
    }
  }

  async updateTaxJurisdiction(id: string, name: string): Promise<TaxJurisdiction | null> {
    try {
      const result = await this.pool.query('UPDATE tax_jurisdictions SET name = $2 WHERE id = $1 RETURNING id, name', [id, name]);
      return result.rows[0] ? toTaxJurisdiction(result.rows[0]) : null;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return null;
      logger.error('Error updating tax jurisdiction:', error);
      throw new DatabaseError('Failed to update tax jurisdiction');
    }
  }

  async deleteTaxJurisdiction(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query('DELETE FROM tax_jurisdictions WHERE id = $1', [id]);
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return false;
      logger.error('Error deleting tax jurisdiction:', error);
      throw new DatabaseError('Failed to delete tax jurisdiction');
    }
  }

  async listTaxRates(): Promise<TaxRate[]> {
    try {
      const result = await this.pool.query(`SELECT ${TAX_RATE_COLS} FROM tax_rates ORDER BY name`);
      return result.rows.map(toTaxRate);
    } catch (error) {
      logger.error('Error listing tax rates:', error);
      throw new DatabaseError('Failed to list tax rates');
    }
  }

  async createTaxRate(input: TaxRateInput): Promise<TaxRate> {
    try {
      const result = await this.pool.query(
        `INSERT INTO tax_rates (jurisdiction_id, name, rate_bps, active) VALUES ($1, $2, $3, $4)
         RETURNING ${TAX_RATE_COLS}`,
        [input.jurisdictionId, input.name, input.rateBps, input.active]
      );
      return toTaxRate(result.rows[0]);
    } catch (error) {
      throw taxWriteError(error, 'create tax rate');
    }
  }

  async updateTaxRate(id: string, patch: Partial<TaxRateInput>): Promise<TaxRate | null> {
    try {
      const result = await this.pool.query(
        `UPDATE tax_rates SET jurisdiction_id = COALESCE($2, jurisdiction_id), name = COALESCE($3, name),
           rate_bps = COALESCE($4, rate_bps), active = COALESCE($5, active)
         WHERE id = $1 RETURNING ${TAX_RATE_COLS}`,
        [id, patch.jurisdictionId ?? null, patch.name ?? null, patch.rateBps ?? null, patch.active ?? null]
      );
      return result.rows[0] ? toTaxRate(result.rows[0]) : null;
    } catch (error) {
      throw taxWriteError(error, 'update tax rate');
    }
  }

  async deleteTaxRate(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query('DELETE FROM tax_rates WHERE id = $1', [id]);
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return false;
      logger.error('Error deleting tax rate:', error);
      throw new DatabaseError('Failed to delete tax rate');
    }
  }

  async listTaxClasses(): Promise<TaxClass[]> {
    try {
      const result = await this.pool.query(`SELECT ${TAX_CLASS_COLS} FROM tax_classes c ORDER BY c.name`);
      return result.rows.map(toTaxClass);
    } catch (error) {
      logger.error('Error listing tax classes:', error);
      throw new DatabaseError('Failed to list tax classes');
    }
  }

  async createTaxClass(input: TaxClassInput): Promise<TaxClass> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const created = await client.query('INSERT INTO tax_classes (name, kind) VALUES ($1, $2) RETURNING id', [input.name, input.kind]);
      const id = created.rows[0].id as string;
      await setTaxClassRates(client, id, input.rateIds);
      const row = await client.query(`SELECT ${TAX_CLASS_COLS} FROM tax_classes c WHERE c.id = $1`, [id]);
      await client.query('COMMIT');
      return toTaxClass(row.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      throw taxWriteError(error, 'create tax class');
    } finally {
      client.release();
    }
  }

  async updateTaxClass(id: string, patch: Partial<TaxClassInput>): Promise<TaxClass | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const updated = await client.query(
        'UPDATE tax_classes SET name = COALESCE($2, name), kind = COALESCE($3, kind) WHERE id = $1 RETURNING id',
        [id, patch.name ?? null, patch.kind ?? null]
      );
      if (!updated.rows[0]) {
        await client.query('ROLLBACK');
        return null;
      }
      if (patch.rateIds) await setTaxClassRates(client, id, patch.rateIds);
      const row = await client.query(`SELECT ${TAX_CLASS_COLS} FROM tax_classes c WHERE c.id = $1`, [id]);
      await client.query('COMMIT');
      return toTaxClass(row.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      throw taxWriteError(error, 'update tax class');
    } finally {
      client.release();
    }
  }

  async deleteTaxClass(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query('DELETE FROM tax_classes WHERE id = $1', [id]);
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return false;
      logger.error('Error deleting tax class:', error);
      throw new DatabaseError('Failed to delete tax class');
    }
  }

  // Modifiers
  private async fetchModifierGroups(id?: string): Promise<ModifierGroup[]> {
    try {
      const groups = await this.pool.query(
        `SELECT ${MODIFIER_GROUP_COLS} FROM modifier_groups WHERE deleted_at IS NULL AND ($1::uuid IS NULL OR id = $1) ORDER BY name, id`,
        [id ?? null]
      );
      const options = await this.pool.query(
        `SELECT ${MODIFIER_OPTION_COLS} FROM modifier_options
         WHERE deleted_at IS NULL AND group_id = ANY($1::uuid[]) ORDER BY sort_order, name, id`,
        [groups.rows.map((g) => g.id)]
      );
      return buildModifierGroups(groups.rows, options.rows);
    } catch (error) {
      logger.error('Error reading modifier groups:', error);
      throw new DatabaseError('Failed to read modifier groups');
    }
  }

  async listModifierGroups(): Promise<ModifierGroup[]> {
    return this.fetchModifierGroups();
  }

  async createModifierGroup(input: ModifierGroupInput): Promise<ModifierGroup> {
    try {
      const created = await this.pool.query(
        `INSERT INTO modifier_groups (name, default_min_selections, default_max_selections, default_is_required)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [input.name, input.defaultMinSelections, input.defaultMaxSelections, input.defaultIsRequired]
      );
      return (await this.fetchModifierGroups(created.rows[0].id))[0];
    } catch (error) {
      logger.error('Error creating modifier group:', error);
      throw new DatabaseError('Failed to create modifier group');
    }
  }

  async updateModifierGroup(id: string, patch: Partial<ModifierGroupInput>): Promise<ModifierGroup | null> {
    try {
      const updated = await this.pool.query(
        `UPDATE modifier_groups SET name = COALESCE($2, name),
           default_min_selections = COALESCE($3, default_min_selections),
           default_max_selections = CASE WHEN $4::boolean THEN $5::int ELSE default_max_selections END,
           default_is_required = COALESCE($6, default_is_required)
         WHERE id = $1 AND deleted_at IS NULL RETURNING id`,
        [
          id,
          patch.name ?? null,
          patch.defaultMinSelections ?? null,
          patch.defaultMaxSelections !== undefined,
          patch.defaultMaxSelections ?? null,
          patch.defaultIsRequired ?? null,
        ]
      );
      return updated.rows[0] ? (await this.fetchModifierGroups(id))[0] : null;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return null;
      logger.error('Error updating modifier group:', error);
      throw new DatabaseError('Failed to update modifier group');
    }
  }

  async deleteModifierGroup(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query('UPDATE modifier_groups SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL', [id]);
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return false;
      logger.error('Error deleting modifier group:', error);
      throw new DatabaseError('Failed to delete modifier group');
    }
  }

  /** Null when the group does not exist (or was deleted). */
  async createModifierOption(groupId: string, input: ModifierOptionInput): Promise<ModifierOption | null> {
    try {
      const result = await this.pool.query(
        `INSERT INTO modifier_options (group_id, name, price_delta_cents, sort_order, is_default, sold_out)
         SELECT id, $2, $3, $4, $5, $6 FROM modifier_groups WHERE id = $1 AND deleted_at IS NULL
         RETURNING ${MODIFIER_OPTION_COLS}`,
        [groupId, input.name, toCents(input.priceDelta), input.sortOrder, input.isDefault, input.soldOut]
      );
      return result.rows[0] ? mapModifierOption(result.rows[0]) : null;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return null;
      logger.error('Error creating modifier option:', error);
      throw new DatabaseError('Failed to create modifier option');
    }
  }

  async updateModifierOption(id: string, patch: Partial<ModifierOptionInput>): Promise<ModifierOption | null> {
    try {
      const result = await this.pool.query(
        `UPDATE modifier_options SET name = COALESCE($2, name), price_delta_cents = COALESCE($3, price_delta_cents),
           sort_order = COALESCE($4, sort_order), is_default = COALESCE($5, is_default), sold_out = COALESCE($6, sold_out)
         WHERE id = $1 AND deleted_at IS NULL RETURNING ${MODIFIER_OPTION_COLS}`,
        [
          id,
          patch.name ?? null,
          patch.priceDelta === undefined ? null : toCents(patch.priceDelta),
          patch.sortOrder ?? null,
          patch.isDefault ?? null,
          patch.soldOut ?? null,
        ]
      );
      return result.rows[0] ? mapModifierOption(result.rows[0]) : null;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return null;
      logger.error('Error updating modifier option:', error);
      throw new DatabaseError('Failed to update modifier option');
    }
  }

  async deleteModifierOption(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query('UPDATE modifier_options SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL', [id]);
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return false;
      logger.error('Error deleting modifier option:', error);
      throw new DatabaseError('Failed to delete modifier option');
    }
  }

  /** The groups a product sells, with the binding's overrides applied and live options only. */
  async listProductModifierGroups(productId: string): Promise<ProductModifierGroup[]> {
    try {
      const rows = await this.pool.query(
        `SELECT g.id AS group_id, g.name, g.default_min_selections, g.default_max_selections, g.default_is_required,
                b.sort_order, b.override_min, b.override_max, b.override_is_required
         FROM product_modifier_groups b JOIN modifier_groups g ON g.id = b.group_id
         WHERE b.product_id = $1 AND g.deleted_at IS NULL ORDER BY b.sort_order, g.name, g.id`,
        [productId]
      );
      const options = await this.pool.query(
        `SELECT ${MODIFIER_OPTION_COLS} FROM modifier_options
         WHERE deleted_at IS NULL AND group_id = ANY($1::uuid[]) ORDER BY sort_order, name, id`,
        [rows.rows.map((r) => r.group_id)]
      );
      return buildProductModifierGroups(rows.rows, options.rows);
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return [];
      logger.error('Error listing product modifier groups:', error);
      throw new DatabaseError('Failed to list product modifier groups');
    }
  }

  /** Replaces the product's bindings. An unknown product or group is a 400. */
  async setProductModifierGroups(productId: string, bindings: ProductModifierBinding[]): Promise<ProductModifierGroup[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM product_modifier_groups WHERE product_id = $1', [productId]);
      for (const b of bindings) {
        const inserted = await client.query(
          `INSERT INTO product_modifier_groups (product_id, group_id, sort_order, override_min, override_max, override_is_required)
           SELECT $1, id, $3, $4, $5, $6 FROM modifier_groups WHERE id = $2 AND deleted_at IS NULL`,
          [productId, b.groupId, b.sortOrder, b.overrideMin, b.overrideMax, b.overrideIsRequired]
        );
        if (inserted.rowCount === 0) throw new ValidationError('Unknown modifier group');
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      if (error instanceof ValidationError) throw error;
      if (isForeignKeyViolation(error) || isInvalidTextRepresentation(error)) {
        throw new ValidationError('Unknown product or modifier group');
      }
      logger.error('Error setting product modifier groups:', error);
      throw new DatabaseError('Failed to set product modifier groups');
    } finally {
      client.release();
    }
    return this.listProductModifierGroups(productId);
  }

  async setProductSoldOut(productId: string, soldOut: boolean): Promise<boolean> {
    try {
      const result = await this.pool.query('UPDATE products SET sold_out = $2 WHERE id = $1', [productId, soldOut]);
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return false;
      logger.error('Error setting product sold out:', error);
      throw new DatabaseError('Failed to update product');
    }
  }

  // Quick keys (favorites grid)
  async listQuickKeys(registerId: string | null): Promise<QuickKey[]> {
    try {
      const result = await this.pool.query(
        `SELECT id, register_id, product_id, position FROM quick_keys
         WHERE register_id IS NOT DISTINCT FROM $1::uuid ORDER BY position`,
        [registerId]
      );
      return result.rows.map(toQuickKey);
    } catch (error) {
      logger.error('Error listing quick keys:', error);
      throw new DatabaseError('Failed to list quick keys');
    }
  }

  /** Replaces one grid wholesale; array order becomes `position`. */
  async replaceQuickKeys(registerId: string | null, productIds: string[]): Promise<QuickKey[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM quick_keys WHERE register_id IS NOT DISTINCT FROM $1::uuid', [registerId]);
      await client.query(
        `INSERT INTO quick_keys (register_id, product_id, position)
         SELECT $1::uuid, t.product_id, t.ord - 1 FROM unnest($2::uuid[]) WITH ORDINALITY AS t(product_id, ord)`,
        [registerId, productIds]
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      if (isForeignKeyViolation(error) || isInvalidTextRepresentation(error)) {
        throw new ValidationError('Unknown product or register');
      }
      logger.error('Error saving quick keys:', error);
      throw new DatabaseError('Failed to save quick keys');
    } finally {
      client.release();
    }
    return this.listQuickKeys(registerId);
  }

  // Webhook subscriptions (admin)
  async listWebhookSubscriptions(): Promise<WebhookSubscription[]> {
    try {
      const result = await this.pool.query(
        `SELECT ${WEBHOOK_SUB_COLS} FROM webhook_subscriptions ORDER BY created_at DESC`
      );
      return result.rows.map(toWebhookSubscription);
    } catch (error) {
      logger.error('Error listing webhook subscriptions:', error);
      throw new DatabaseError('Failed to list webhook subscriptions');
    }
  }

  async createWebhookSubscription(
    url: string,
    secretEnc: string,
    events: string[],
    includeCustomerContact = true
  ): Promise<WebhookSubscription> {
    try {
      const result = await this.pool.query(
        `INSERT INTO webhook_subscriptions (url, secret_enc, events, include_customer_contact)
         VALUES ($1, $2, $3::jsonb, $4)
         RETURNING ${WEBHOOK_SUB_COLS}`,
        [url, secretEnc, JSON.stringify(events), includeCustomerContact]
      );
      return toWebhookSubscription(result.rows[0]);
    } catch (error) {
      logger.error('Error creating webhook subscription:', error);
      throw new DatabaseError('Failed to create webhook subscription');
    }
  }

  async updateWebhookSubscription(
    id: string,
    patch: { url?: string; events?: string[]; active?: boolean; includeCustomerContact?: boolean }
  ): Promise<WebhookSubscription | null> {
    try {
      const result = await this.pool.query(
        `UPDATE webhook_subscriptions
         SET url = COALESCE($2, url), events = COALESCE($3::jsonb, events), active = COALESCE($4, active),
             include_customer_contact = COALESCE($5::boolean, include_customer_contact)
         WHERE id = $1 RETURNING ${WEBHOOK_SUB_COLS}`,
        [
          id,
          patch.url ?? null,
          patch.events ? JSON.stringify(patch.events) : null,
          patch.active ?? null,
          patch.includeCustomerContact ?? null,
        ]
      );
      return result.rows[0] ? toWebhookSubscription(result.rows[0]) : null;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return null;
      logger.error('Error updating webhook subscription:', error);
      throw new DatabaseError('Failed to update webhook subscription');
    }
  }

  async deleteWebhookSubscription(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query('DELETE FROM webhook_subscriptions WHERE id = $1', [id]);
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return false;
      logger.error('Error deleting webhook subscription:', error);
      throw new DatabaseError('Failed to delete webhook subscription');
    }
  }

  /** The old secret keeps signing until `prevExpiresAt` (epoch ms). */
  async rotateWebhookSecret(id: string, secretEnc: string, prevExpiresAt: number): Promise<WebhookSubscription | null> {
    try {
      const result = await this.pool.query(
        `UPDATE webhook_subscriptions
         SET secret_prev_enc = secret_enc, secret_prev_expires_at = to_timestamp($3::double precision / 1000),
             secret_enc = $2
         WHERE id = $1 RETURNING ${WEBHOOK_SUB_COLS}`,
        [id, secretEnc, prevExpiresAt]
      );
      return result.rows[0] ? toWebhookSubscription(result.rows[0]) : null;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return null;
      logger.error('Error rotating webhook secret:', error);
      throw new DatabaseError('Failed to rotate webhook secret');
    }
  }

  async listWebhookDeliveries(status: string | undefined, limit: number): Promise<WebhookDeliveryRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT d.id, d.event_id, e.event_type, d.subscription_id, d.status, d.attempts, d.next_attempt_at,
                d.last_status_code, d.last_error, d.created_at
         FROM webhook_deliveries d JOIN outbox_events e ON e.id = d.event_id
         WHERE ($1::text IS NULL OR d.status = $1)
         ORDER BY d.created_at DESC LIMIT $2`,
        [status ?? null, limit]
      );
      return result.rows.map((r) => ({
        id: r.id,
        eventId: r.event_id,
        eventType: r.event_type,
        subscriptionId: r.subscription_id,
        status: r.status,
        attempts: r.attempts,
        nextAttemptAt: new Date(r.next_attempt_at).getTime(),
        lastStatusCode: r.last_status_code,
        lastError: r.last_error,
        createdAt: new Date(r.created_at).getTime(),
      }));
    } catch (error) {
      logger.error('Error listing webhook deliveries:', error);
      throw new DatabaseError('Failed to list webhook deliveries');
    }
  }

  async redeliverWebhook(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        `UPDATE webhook_deliveries SET status = 'pending', attempts = 0, next_attempt_at = NOW(), last_error = NULL
         WHERE id = $1`,
        [id]
      );
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return false;
      logger.error('Error redelivering webhook:', error);
      throw new DatabaseError('Failed to redeliver webhook');
    }
  }

  // Order Operations
  /**
   * Payments, and any store credit or gift card they spend, on the caller's client so a failure rolls
   * the sale back with them: redeeming a credit in a separate step could burn it for a sale that never
   * happened. Shared by createOrder and payPickupOrder.
   */
  private async applyPaymentsTx(
    client: PoolClient,
    orderId: string,
    inputs: unknown,
    ctx: { registerId?: unknown; giftCardActorId?: unknown }
  ): Promise<{ payments: DbRow[]; giftCardsRedeemed: Array<{ id: string; last4: string; balanceCents: number }> }> {
    const payments = [];
    const giftCardsRedeemed: Array<{ id: string; last4: string; balanceCents: number }> = [];
    if (Array.isArray(inputs)) {
      for (const payment of inputs as Array<Record<string, unknown>>) {
        if (payment.method === 'store_credit') {
          const redeemed = await client.query(
            `UPDATE store_credits
             SET remaining_amount_cents = remaining_amount_cents - $2,
                 status = CASE WHEN remaining_amount_cents - $2 <= 0 THEN 'used' ELSE status END,
                 used_at = CASE WHEN remaining_amount_cents - $2 <= 0 THEN NOW() ELSE used_at END,
                 used_order_id = $3
             WHERE UPPER(code) = UPPER($1)
               AND status = 'active'
               AND remaining_amount_cents >= $2
               AND (expires_at IS NULL OR expires_at > NOW())
             RETURNING id`,
            [payment.reference, toCents(Number(payment.amount)), orderId]
          );

          if (redeemed.rowCount === 0) {
            throw new ValidationError(
              'That store credit is not available for the amount requested'
            );
          }
        }

        if (payment.method === 'membership_credit') {
          // `reference` is the subscription id, bound by the route from the order's customer.
          await this.spendMembershipCreditTx(client, {
            subscriptionId: String(payment.reference),
            amountCents: toCents(Number(payment.amount)),
            orderId,
          });
        }

        if (payment.method === 'gift_card') {
          // Row-locks the card (FOR UPDATE) and re-reads its balance on this transaction's client, so
          // concurrent checkouts queue and cannot overdraw; a shortfall rolls the whole sale back.
          // `reference` is the card id.
          const card = await this.redeemGiftCardTx(client, {
            cardId: String(payment.reference),
            amountCents: toCents(Number(payment.amount)),
            orderId: orderId,
            actorId: (ctx.giftCardActorId as string | null | undefined) ?? null,
            nowMs: Date.now(),
          });
          giftCardsRedeemed.push({ id: card.id, last4: card.last4, balanceCents: card.balanceCents });
        }

        const inserted = await client.query(
          `INSERT INTO payments (order_id, method, amount_cents, reference, register_id, tender_type_id, tender_name)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING *`,
          [
            orderId,
            payment.method,
            toCents(Number(payment.amount)),
            payment.reference ?? null,
            ctx.registerId ?? null,
            payment.tenderTypeId ?? null,
            payment.tenderName ?? null,
          ]
        );
        payments.push(mapPaymentRow(inserted.rows[0]));
      }
    }
    return { payments, giftCardsRedeemed };
  }

  async createOrder(order: Record<string, unknown>): Promise<Record<string, unknown>> {
    const client = await this.pool.connect();
    
    try {
      await client.query('BEGIN');

      // Row-level security hides another org's campaign here, where a foreign key would not.
      const campaign = order.campaignId ? await this.campaignTag(client, String(order.campaignId)) : null;

      // Insert order
      const orderResult = await client.query(
        `INSERT INTO orders (subtotal_cents, discount_total_cents, tax_total_cents, total_cents, payment_method, customer_email, customer_phone, card_transaction_id, card_auth_code, card_receipt, amount_tendered_cents, change_given_cents, register_id, cashier_user_id, drawer_session_id, override_by_user_id, tip_cents, tax_exempt_certificate, tax_exempt_reason, gift_card_sold_cents, external_source, external_id, customer_name, fulfillment_status, pickup_code, paid, external_paid_cents, price_mismatch, idempotency_key, offline_created_at, offline_price_diff_cents, donation_cents, campaign_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33)
         RETURNING *`,
        [
          toCents(Number(order.subtotal)),
          toCents(Number(order.discountTotal || 0)),
          toCents(Number(order.taxTotal || 0)),
          toCents(Number(order.total)),
          order.paymentMethod,
          order.customerEmail,
          order.customerPhone,
          order.cardTransactionId ?? null,
          order.cardAuthCode ?? null,
          order.cardReceipt === undefined || order.cardReceipt === null
            ? null
            : JSON.stringify(order.cardReceipt),
          toCentsOrNull(order.amountTendered),
          toCentsOrNull(order.changeGiven),
          order.registerId ?? null,
          order.cashierUserId ?? null,
          order.drawerSessionId ?? null,
          order.overrideByUserId ?? null,
          toCents(Number(order.tip || 0)),
          order.taxExemptCertificate ?? null,
          order.taxExemptReason ?? null,
          Number(order.giftCardSoldCents || 0),
          order.externalSource ?? null,
          order.externalId ?? null,
          order.customerName ?? null,
          order.fulfillmentStatus ?? null,
          order.pickupCode ?? null,
          order.paid !== false,
          order.externalPaidCents ?? null,
          order.priceMismatch === true,
          order.idempotencyKey ?? null,
          order.offlineCreatedAt ?? null,
          order.offlinePriceDiffCents ?? null,
          Number(order.donationCents || 0),
          order.campaignId ?? null,
        ]
      );

      const newOrder = orderResult.rows[0];

      // Insert order items and update stock
      const items = [];
      if (Array.isArray(order.items) && order.items.length > 0) {
        for (const item of order.items) {
          const itemResult = await client.query(
            `INSERT INTO order_items 
             (order_id, product_id, variant_id, name_snapshot, size, color, quantity, unit_price_cents, line_discount_cents, line_total_cents, notes, tax_cents, tax_detail)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             RETURNING *`,
            [
              newOrder.id,
              item.productId,
              item.variantId,
              item.nameSnapshot,
              item.size,
              item.color,
              item.quantity,
              toCents(Number(item.unitPrice)),
              toCents(Number(item.lineDiscount || 0)),
              toCents(Number(item.lineTotal)),
              item.notes,
              item.taxCents === undefined ? null : item.taxCents,
              item.taxDetail === undefined ? null : JSON.stringify(item.taxDetail),
            ]
          );
          const itemModifiers: OrderItemModifier[] = [];
          for (const m of (item.modifiers as OrderItemModifier[] | undefined) ?? []) {
            await client.query(
              `INSERT INTO order_item_modifiers (order_item_id, option_id, name, price_delta_cents)
               VALUES ($1, $2, $3, $4)`,
              [itemResult.rows[0].id, m.optionId, m.name, toCents(m.priceDelta)]
            );
            itemModifiers.push(m);
          }
          items.push({ ...itemResult.rows[0], modifiers: itemModifiers });

          // Decrement stock, conditionally.
          //
          // `WHERE stock >= $1` is what makes this safe under concurrency: the
          // repricing pass checks stock before this transaction opens, so two
          // registers selling the last unit can both pass that check. The row
          // lock here means only one of them matches, and the other updates
          // nothing and rolls the whole order back.
          //
          // The previous `GREATEST(0, stock - $1)` did the opposite - it clamped
          // at zero and reported success, so an oversold item silently sat at 0
          // stock while both sales were recorded.
          if (item.variantId && item.productId !== GIFT_CARD_LINE_ID && item.productId !== DONATION_LINE_ID) {
            const stockResult = await client.query(
              `UPDATE product_variants 
               SET stock = stock - $1
               WHERE id = $2 AND stock >= $1`,
              [item.quantity, item.variantId]
            );

            if (stockResult.rowCount === 0) {
              throw new ValidationError(
                `Not enough stock for "${item.nameSnapshot ?? item.productId}"`
              );
            }
          }
        }
      }

      // The per-rate tax breakdown rides in the same transaction as the order it explains.
      for (const t of (order.taxLines as OrderTaxLineInput[] | undefined) ?? []) {
        await client.query(
          `INSERT INTO order_tax_lines (order_id, rate_id, name, rate_bps, taxable_cents, tax_cents)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [newOrder.id, t.rateId, t.name, t.rateBps, t.taxableCents, t.taxCents]
        );
      }

      // Payments and any credit they spend share the order's transaction (see applyPaymentsTx).
      const { payments, giftCardsRedeemed } = await this.applyPaymentsTx(client, newOrder.id, order.payments, {
        registerId: order.registerId,
        giftCardActorId: order.giftCardActorId,
      });

      // Points spent on this sale are debited here, on the order's own client: a balance another register
      // already spent makes this throw and the whole sale rolls back, so a discount is never given without a debit.
      const redemption = order.loyaltyRedemption as { customerId: string; points: number; discountCents: number } | undefined;
      if (redemption) {
        await applyLoyaltyPointsOnClient(client, {
          customerId: redemption.customerId,
          type: 'redeem',
          points: -redemption.points,
          orderId: newOrder.id,
          description: 'Redeemed at checkout',
          orderTotalCents: toCents(Number(order.total ?? 0)),
          discountCents: redemption.discountCents,
          actorId: (order.loyaltyActorId as string | null | undefined) ?? null,
        });
      }

      // Free membership items are counted in the order's transaction, under the usage row lock.
      const membershipUse = (order.membershipUse as BenefitUse[] | undefined) ?? [];
      for (const use of membershipUse) {
        await this.recordBenefitUseTx(client, use);
      }
      // Kept on the order so a return knows which units were free.
      if (membershipUse.length > 0) {
        await client.query('UPDATE orders SET membership_use = $1::jsonb WHERE id = $2', [JSON.stringify(membershipUse), newOrder.id]);
      }

      // Cards sold in this order are issued in the same transaction, so a paid sale always has its card.
      const giftCardsIssued = [];
      for (const sale of (order.giftCardsToIssue as NewGiftCard[] | undefined) ?? []) {
        const card = await this.issueGiftCardTx(client, { ...sale, orderId: newOrder.id });
        giftCardsIssued.push({ id: card.id, last4: card.last4, amountCents: sale.amountCents, expiresAt: card.expiresAt });
      }

      const created = {
        ...mapOrderRow(newOrder),
        items: items.map((row) => ({ ...mapOrderItemRow(row), modifiers: row.modifiers })),
        payments,
        giftCardsRedeemed,
        giftCardsIssued,
        campaign,
      };
      await insertOutboxEvent(client, 'order.created', withOrderCreatedData(created));

      await client.query('COMMIT');

      return created;
    } catch (error) {
      await client.query('ROLLBACK');

      // A stock or gift card conflict is the caller's problem, not the server's: let it
      // through as the 4xx it is, rather than flattening it into a generic
      // "Failed to create order" 500 that tells the cashier nothing.
      if (isDuplicateExternalOrder(error)) {
        throw new ConflictError('That external order was already received', DUPLICATE_EXTERNAL_ORDER);
      }
      if (isDuplicateIdempotencyKey(error)) {
        throw new ConflictError('That sale was already received', DUPLICATE_IDEMPOTENCY_KEY);
      }
      if (error instanceof AppError) throw error;

      logger.error('Error creating order:', error);
      throw new DatabaseError('Failed to create order');
    } finally {
      client.release();
    }
  }

  /** The order a till already created under this idempotency key, or null (the unique index makes it at most one). */
  async getOrderByIdempotencyKey(orgId: string, key: string): Promise<Record<string, unknown> | null> {
    try {
      const result = await this.pool.query(
        'SELECT id FROM orders WHERE org_id = $1::uuid AND idempotency_key = $2::text',
        [orgId, key]
      );
      return result.rows[0] ? await this.getOrderById(result.rows[0].id) : null;
    } catch (error) {
      logger.error('Error trying to get order by idempotency key:', error);
      throw new DatabaseError('Failed to get order by idempotency key');
    }
  }

  /** The order an inbound sender already created under this id, or null (the unique index makes it at most one). */
  async getOrderByExternalId(orgId: string, source: string, externalId: string): Promise<Record<string, unknown> | null> {
    try {
      const result = await this.pool.query(
        'SELECT id FROM orders WHERE org_id = $1 AND external_source = $2 AND external_id = $3',
        [orgId, source, externalId]
      );
      return result.rows[0] ? await this.getOrderById(result.rows[0].id) : null;
    } catch (error) {
      logger.error('Error trying to get order by external id:', error);
      throw new DatabaseError('Failed to get order by external id');
    }
  }

  /** Ids of pickup orders in these states (newest first), narrowed to a search when one is given. The caller loads each. */
  async findPickupOrderIds(statuses: string[], search: PickupSearch | null, limit: number): Promise<string[]> {
    try {
      const match = search
        ? "AND (pickup_code = $2::text OR LOWER(customer_name) LIKE $3::text ESCAPE '\\' OR customer_phone LIKE $4::text ESCAPE '\\')"
        : '';
      const args = search ? [search.code, search.namePattern, search.phonePattern] : [];
      const result = await this.pool.query(
        `SELECT id FROM orders WHERE fulfillment_status = ANY($1::text[]) ${match} ORDER BY created_at DESC LIMIT $${args.length + 2}`,
        [statuses, ...args, limit]
      );
      return result.rows.map((r) => r.id);
    } catch (error) {
      logger.error('Error finding pickup orders:', error);
      throw new DatabaseError('Failed to find pickup orders');
    }
  }

  /** Moves an order between fulfillment states and queues `order.status_changed` in the same transaction; refuses if it is no longer in `from`. */
  async transitionFulfillment(id: string, from: string, to: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const moved = await client.query(
        'UPDATE orders SET fulfillment_status = $2 WHERE id = $1::uuid AND fulfillment_status = $3 RETURNING *',
        [id, to, from]
      );
      if (moved.rowCount === 0) throw new ConflictError('This order was changed by someone else; reload and try again');
      await insertOutboxEvent(client, 'order.status_changed', statusChangedPayload(moved.rows[0], from, to));
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (error instanceof AppError) throw error;
      logger.error('Error changing fulfillment status:', error);
      throw new DatabaseError('Failed to change fulfillment status');
    } finally {
      client.release();
    }
  }

  /** Takes the one cancel claim on a not-yet-handed-over order; false when another request holds a fresh claim or the order is not cancellable. */
  async claimPickupCancel(id: string, now: number): Promise<boolean> {
    try {
      const claimed = await this.pool.query(
        `UPDATE orders SET cancel_claimed_at = $2
         WHERE id = $1::uuid AND fulfillment_status = ANY($3::text[]) AND (cancel_claimed_at IS NULL OR cancel_claimed_at < $4)`,
        [id, now, [...CANCELLABLE_STATUSES], now - CANCEL_CLAIM_STALE_MS]
      );
      return claimed.rowCount === 1;
    } catch (error) {
      logger.error('Error claiming pickup cancel:', error);
      throw new DatabaseError('Failed to cancel the order');
    }
  }

  /** Gives the claim back after a refund failed, so the cancel can be retried straight away. */
  async releasePickupCancel(id: string): Promise<void> {
    try {
      await this.pool.query("UPDATE orders SET cancel_claimed_at = NULL WHERE id = $1::uuid AND fulfillment_status != 'CANCELED'", [id]);
    } catch (error) {
      logger.error('Error releasing pickup cancel:', error);
      throw new DatabaseError('Failed to release the cancel claim');
    }
  }

  /** Under the claim: marks the order CANCELED, puts its stock back and queues order.status_changed saying who refunds, atomically. */
  async completePickupCancel(id: string, refund: CancelRefund): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query('SELECT * FROM orders WHERE id = $1::uuid AND cancel_claimed_at IS NOT NULL FOR UPDATE', [id]);
      const before = locked.rows[0];
      const from = String(before?.fulfillment_status);
      if (!before || !(CANCELLABLE_STATUSES as readonly string[]).includes(from)) {
        throw new ConflictError('This order can no longer be cancelled');
      }
      await client.query("UPDATE orders SET fulfillment_status = 'CANCELED' WHERE id = $1::uuid", [id]);
      await client.query(
        `UPDATE product_variants v SET stock = v.stock + i.quantity
         FROM order_items i WHERE i.order_id = $1::uuid AND i.variant_id = v.id AND i.product_id IS DISTINCT FROM $2::uuid`,
        [id, GIFT_CARD_LINE_ID]
      );
      await insertOutboxEvent(client, 'order.status_changed', statusChangedPayload(before, from, 'CANCELED', { refund }));
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (error instanceof AppError) throw error;
      logger.error('Error completing pickup cancel:', error);
      throw new DatabaseError('Failed to cancel the order');
    } finally {
      client.release();
    }
  }

  /** Records tender against an unpaid inbound order and marks it paid, atomically; refuses an order that is already paid. */
  async payPickupOrder(id: string, input: PickupPaymentInput): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const marked = await client.query(
        `UPDATE orders SET paid = TRUE, payment_method = $2, amount_tendered_cents = $3, change_given_cents = $4,
                register_id = $5::uuid, cashier_user_id = $6::uuid, drawer_session_id = $7::uuid
         WHERE id = $1::uuid AND paid = FALSE AND fulfillment_status IS NOT NULL AND cancel_claimed_at IS NULL`,
        [
          id,
          input.paymentMethod,
          toCentsOrNull(input.amountTendered),
          toCentsOrNull(input.changeGiven),
          input.registerId,
          input.cashierUserId ?? null,
          input.drawerSessionId,
        ]
      );
      if (marked.rowCount === 0) throw new ConflictError('This order is already paid');
      await this.applyPaymentsTx(client, id, input.payments, { registerId: input.registerId, giftCardActorId: input.giftCardActorId });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (error instanceof AppError) throw error;
      logger.error('Error paying pickup order:', error);
      throw new DatabaseError('Failed to record payment');
    } finally {
      client.release();
    }
  }

  /** Enabled variants with this exact SKU; two or more means the SKU is ambiguous and the caller must refuse it. */
  async findVariantsBySku(sku: string): Promise<Array<{ productId: string; variantId: string }>> {
    try {
      const result = await this.pool.query(
        'SELECT id, product_id FROM product_variants WHERE sku = $1 AND enabled IS NOT FALSE LIMIT 2',
        [sku]
      );
      return result.rows.map((r) => ({ productId: r.product_id, variantId: r.id }));
    } catch (error) {
      logger.error('Error trying to find variants by sku:', error);
      throw new DatabaseError('Failed to find variants by sku');
    }
  }

  async getAllOrders(): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT * FROM orders ORDER BY created_at DESC`
      );

      // Get all order items in one query for efficiency
      const orderIds = result.rows.map(o => o.id);
      const itemsMap = new Map<string, unknown[]>();
      
      if (orderIds.length > 0) {
        const itemsResult = await this.pool.query(
          `SELECT * FROM order_items WHERE order_id = ANY($1::uuid[])`,
          [orderIds]
        );
        
        // Group items by order_id
        itemsResult.rows.forEach((item) => {
          const orderId = item.order_id;
          if (!itemsMap.has(orderId)) {
            itemsMap.set(orderId, []);
          }
          itemsMap.get(orderId)!.push(mapOrderItemRow(item));
        });
      }

      return result.rows.map((order) => ({
        ...mapOrderRow(order),
        items: itemsMap.get(order.id) || [],
      }));
    } catch (error) {
      logger.error('Error getting all orders:', error);
      throw new DatabaseError('Failed to get orders');
    }
  }

  async getOrderById(id: string): Promise<Record<string, unknown> | null> {
    try {
      const orderResult = await this.pool.query(
        // Joined so a receipt can name the till and the cashier rather than
        // print two UUIDs. LEFT JOINs: an order predating registers, or one
        // rung before PIN sign-in existed, still has to render.
        `SELECT o.*,
                r.display_code AS register_display_code,
                u.name AS cashier_name
         FROM orders o
         LEFT JOIN registers r ON r.id = o.register_id
         LEFT JOIN users u ON u.id = o.cashier_user_id
         WHERE o.id = $1`,
        [id]
      );

      if (orderResult.rows.length === 0) {
        return null;
      }

      const order = orderResult.rows[0];

      const itemsResult = await this.pool.query(
        'SELECT * FROM order_items WHERE order_id = $1',
        [id]
      );

      // Payments belong on the detail view: without them a receipt cannot show
      // how a split sale was actually paid, only the 'Split' summary.
      const paymentsResult = await this.pool.query(
        'SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at',
        [id]
      );

      const taxLinesResult = await this.pool.query(
        'SELECT * FROM order_tax_lines WHERE order_id = $1 AND return_id IS NULL ORDER BY name, rate_bps',
        [id]
      );

      const modifiersResult = await this.pool.query(
        'SELECT * FROM order_item_modifiers WHERE order_item_id = ANY($1::uuid[]) ORDER BY name, id',
        [itemsResult.rows.map((item) => item.id)]
      );

      return {
        ...mapOrderRow(order),
        items: itemsResult.rows.map((item) => ({
          ...mapOrderItemRow(item),
          modifiers: modifiersResult.rows.filter((m) => m.order_item_id === item.id).map(mapOrderItemModifierRow),
        })),
        payments: paymentsResult.rows.map(mapPaymentRow),
        taxLines: taxLinesResult.rows.map(mapOrderTaxLineRow),
      };
    } catch (error) {
      logger.error('Error getting order by ID:', error);
      throw new DatabaseError('Failed to get order');
    }
  }

  async getAllCustomers(): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM customers ORDER BY name ASC'
      );

      return result.rows.map((c) => ({
        id: c.id,
        name: c.name,
        org: c.org,
        email: c.email,
        phone: c.phone,
        address: c.address,
        city: c.city,
        state: c.state,
        zip: c.zip,
        country: c.country,
        notes: c.notes,
        taxExemptCertificate: c.tax_exempt_certificate ?? null,
        createdAt: new Date(c.created_at).getTime(),
        updatedAt: new Date(c.updated_at).getTime(),
      }));
    } catch (error) {
      logger.error('Error getting all customers:', error);
      throw new DatabaseError('Failed to get customers');
    }
  }

  async createCustomer(customer: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const result = await this.pool.query(
        `INSERT INTO customers (name, org, email, phone, address, city, state, zip, country, notes, tax_exempt_certificate)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING *`,
        [
          customer.name,
          customer.org,
          customer.email,
          customer.phone,
          customer.address,
          customer.city,
          customer.state,
          customer.zip,
          customer.country,
          customer.notes,
          customer.taxExemptCertificate ?? null,
        ]
      );

      const created = result.rows[0];
      return {
        id: created.id,
        name: created.name,
        org: created.org,
        email: created.email,
        phone: created.phone,
        address: created.address,
        city: created.city,
        state: created.state,
        zip: created.zip,
        country: created.country,
        notes: created.notes,
        taxExemptCertificate: created.tax_exempt_certificate ?? null,
        createdAt: new Date(created.created_at).getTime(),
        updatedAt: new Date(created.updated_at).getTime(),
      };
    } catch (error) {
      logger.error('Error creating customer:', error);
      throw new DatabaseError('Failed to create customer');
    }
  }

  async getCustomerById(id: string): Promise<Record<string, unknown> | null> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM customers WHERE id = $1',
        [id]
      );

      if (result.rows.length === 0) {
        return null;
      }

      const c = result.rows[0];
      return {
        id: c.id,
        name: c.name,
        org: c.org,
        email: c.email,
        phone: c.phone,
        address: c.address,
        city: c.city,
        state: c.state,
        zip: c.zip,
        country: c.country,
        notes: c.notes,
        taxExemptCertificate: c.tax_exempt_certificate ?? null,
        tags: [],
        lifetimeValue: 0,
        createdAt: new Date(c.created_at).getTime(),
        updatedAt: new Date(c.updated_at).getTime(),
      };
    } catch (error) {
      logger.error('Error getting customer by ID:', error);
      throw new DatabaseError('Failed to get customer');
    }
  }

  async updateCustomer(id: string, customer: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    try {
      const result = await this.pool.query(
        `UPDATE customers SET 
           name = COALESCE($1, name),
           org = COALESCE($2, org),
           email = COALESCE($3, email),
           phone = COALESCE($4, phone),
           address = COALESCE($5, address),
           city = COALESCE($6, city),
           state = COALESCE($7, state),
           zip = COALESCE($8, zip),
           country = COALESCE($9, country),
           notes = COALESCE($10, notes),
           tax_exempt_certificate = COALESCE($11, tax_exempt_certificate),
           updated_at = CURRENT_TIMESTAMP
         WHERE id = $12
         RETURNING *`,
        [
          customer.name,
          customer.org,
          customer.email,
          customer.phone,
          customer.address,
          customer.city,
          customer.state,
          customer.zip,
          customer.country,
          customer.notes,
          customer.taxExemptCertificate ?? null,
          id,
        ]
      );

      if (result.rows.length === 0) {
        return null;
      }

      const c = result.rows[0];
      return {
        id: c.id,
        name: c.name,
        org: c.org,
        email: c.email,
        phone: c.phone,
        address: c.address,
        city: c.city,
        state: c.state,
        zip: c.zip,
        country: c.country,
        notes: c.notes,
        taxExemptCertificate: c.tax_exempt_certificate ?? null,
        tags: [],
        lifetimeValue: 0,
        createdAt: new Date(c.created_at).getTime(),
        updatedAt: new Date(c.updated_at).getTime(),
      };
    } catch (error) {
      logger.error('Error updating customer:', error);
      throw new DatabaseError('Failed to update customer');
    }
  }

  async deleteCustomer(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        'DELETE FROM customers WHERE id = $1 RETURNING id',
        [id]
      );
      return result.rows.length > 0;
    } catch (error) {
      logger.error('Error deleting customer:', error);
      throw new DatabaseError('Failed to delete customer');
    }
  }

  async archiveCustomer(id: string, archivedBy: string, reason?: string): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Get customer data
      const customerResult = await client.query(
        'SELECT * FROM customers WHERE id = $1',
        [id]
      );

      if (customerResult.rows.length === 0) {
        await client.query('ROLLBACK');
        return false;
      }

      const customer = customerResult.rows[0];

      // Insert into archived_customers
      await client.query(
        `INSERT INTO archived_customers 
         (id, name, email, phone, organization, address, city, state, zip, country, notes, 
          created_at, updated_at, archived_by, archive_reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          customer.id, customer.name, customer.email, customer.phone, customer.org,
          customer.address, customer.city, customer.state, customer.zip, customer.country,
          customer.notes, customer.created_at, customer.updated_at, archivedBy, reason
        ]
      );

      // Archive associated quotes.
      //
      // They have to move: `quotes.customer_id` is a foreign key with NO ACTION,
      // so deleting the customer while a quote points at them simply fails.
      //
      // The column names differ between the live table and the archive, and the
      // previous version read `quote.tax` and `quote.valid_until` — neither of
      // which exists. `SELECT *` yields undefined for those, which reaches
      // Postgres as NULL, so an archive whose entire purpose is preserving the
      // record was storing it with the tax and the expiry blanked.
      const quotesResult = await client.query('SELECT * FROM quotes WHERE customer_id = $1', [id]);

      for (const quote of quotesResult.rows) {
        // Line items live in their own table; folded into the archive's `items`
        // JSON so they survive the quote row being deleted.
        const itemsResult = await client.query(
          'SELECT * FROM quote_items WHERE quote_id = $1',
          [quote.id]
        );

        await client.query(
          `INSERT INTO archived_quotes
           (id, customer_id, status, items, subtotal_cents, tax_cents, total_cents, notes, valid_until, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            quote.id,
            quote.customer_id,
            quote.status,
            JSON.stringify(itemsResult.rows),
            quote.subtotal_cents,
            quote.tax_total_cents,
            quote.total_cents,
            quote.notes,
            quote.expires_at,
            quote.created_at,
          ]
        );
      }

      // Orders are deliberately left alone.
      //
      // The previous version selected `FROM orders WHERE customer_id = $1` and
      // then deleted the matches. `orders` has no `customer_id` — it records
      // `customer_email` as a snapshot — so that query raised "column
      // customer_id does not exist" and archiving **any** customer failed with
      // a 500. The feature had never worked.
      //
      // Deleting them would have been worse than the crash: orders are the
      // sales ledger, they are what returns and reporting read, and a customer
      // asking to be archived is not a reason to erase the shop's record of
      // what it sold. They carry the email as a snapshot, so they survive the
      // customer row going away without any dangling reference.

      await client.query('DELETE FROM quote_items WHERE quote_id IN (SELECT id FROM quotes WHERE customer_id = $1)', [id]);
      await client.query('DELETE FROM quotes WHERE customer_id = $1', [id]);
      // Returns, store credit and discount usage are ledger rows like orders: keep them, unlinked.
      // Loyalty accounts belong to the person and have no archive table, so they go with them.
      await client.query('UPDATE returns SET customer_id = NULL WHERE customer_id = $1', [id]);
      await client.query('UPDATE store_credits SET customer_id = NULL WHERE customer_id = $1', [id]);
      await client.query('UPDATE discount_usage SET customer_id = NULL WHERE customer_id = $1', [id]);
      await client.query(
        'DELETE FROM loyalty_transactions WHERE customer_loyalty_id IN (SELECT id FROM customer_loyalty WHERE customer_id = $1)',
        [id]
      );
      await client.query('DELETE FROM customer_loyalty WHERE customer_id = $1', [id]);
      await client.query('DELETE FROM customers WHERE id = $1', [id]);

      await client.query('COMMIT');
      logger.info(`Customer ${id} archived successfully`);
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error archiving customer:', error);
      throw new DatabaseError('Failed to archive customer');
    } finally {
      client.release();
    }
  }

  async permanentDeleteCustomer(id: string): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Check if customer exists and get their email (needed for orders lookup)
      const customerResult = await client.query(
        'SELECT id, email FROM customers WHERE id = $1',
        [id]
      );

      if (customerResult.rows.length === 0) {
        await client.query('ROLLBACK');
        return false;
      }
      
      const customerEmail = customerResult.rows[0].email;

      // Get all return IDs for this customer (returns has customer_id)
      const returnIds = await client.query(
        'SELECT id FROM returns WHERE customer_id = $1',
        [id]
      );
      
      // Get all order IDs for this customer (orders uses customer_email, not customer_id)
      const orderIds = customerEmail 
        ? await client.query('SELECT id FROM orders WHERE customer_email = $1', [customerEmail])
        : { rows: [] };

      // Delete all related records first (order matters due to foreign keys)
      // 1. Delete refund_transactions by return_id or order_id
      if (returnIds.rows.length > 0) {
        const returnIdList = returnIds.rows.map(r => r.id);
        await client.query('DELETE FROM refund_transactions WHERE return_id = ANY($1)', [returnIdList]);
        await client.query('DELETE FROM receipt_emails WHERE return_id = ANY($1)', [returnIdList]);
      }
      if (orderIds.rows.length > 0) {
        const orderIdList = orderIds.rows.map((o: Record<string, unknown>) => o.id as string);
        await client.query('DELETE FROM refund_transactions WHERE order_id = ANY($1)', [orderIdList]);
        await client.query('DELETE FROM receipt_emails WHERE order_id = ANY($1)', [orderIdList]);
        // Delete discount_usage and loyalty_transactions for these orders
        await client.query('DELETE FROM discount_usage WHERE order_id = ANY($1)', [orderIdList]);
        await client.query('DELETE FROM loyalty_transactions WHERE order_id = ANY($1)', [orderIdList]);
        // Delete store credits that were used on these orders
        await client.query('DELETE FROM store_credits WHERE used_order_id = ANY($1)', [orderIdList]);
      }
      
      // 2. Delete store_credits (has customer_id directly and return_id)
      await client.query('DELETE FROM store_credits WHERE customer_id = $1', [id]);
      if (returnIds.rows.length > 0) {
        const returnIdList = returnIds.rows.map(r => r.id);
        await client.query('DELETE FROM store_credits WHERE return_id = ANY($1)', [returnIdList]);
      }
      
      // 3. Delete returns (return_items cascade automatically)
      await client.query('DELETE FROM returns WHERE customer_id = $1', [id]);
      
      // 4. Delete quotes (has customer_id)
      await client.query('DELETE FROM quotes WHERE customer_id = $1', [id]);
      
      // 5. Delete orders (uses customer_email) - order_items cascade automatically
      if (customerEmail) {
        await client.query('DELETE FROM orders WHERE customer_email = $1', [customerEmail]);
      }

      // 6. Discount usage and loyalty accounts linked to the customer directly, not through an order
      await client.query('DELETE FROM discount_usage WHERE customer_id = $1', [id]);
      await client.query(
        'DELETE FROM loyalty_transactions WHERE customer_loyalty_id IN (SELECT id FROM customer_loyalty WHERE customer_id = $1)',
        [id]
      );
      await client.query('DELETE FROM customer_loyalty WHERE customer_id = $1', [id]);

      // 7. Finally delete the customer
      await client.query('DELETE FROM customers WHERE id = $1', [id]);

      await client.query('COMMIT');
      logger.info(`Customer ${id} permanently deleted`);
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error permanently deleting customer:', error);
      throw new DatabaseError('Failed to permanently delete customer');
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
    logger.info('PostgreSQL connection pool closed');
  }

  // ===== Gift cards =====
  // The balance is always the ledger sum. Every write locks the card row (FOR UPDATE) and only then
  // reads the sum, so two concurrent redemptions queue on the lock and the second sees the first's row.

  private async inTransaction<T>(what: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      if (error instanceof AppError) throw error;
      logger.error(`Error in ${what}:`, error);
      throw new DatabaseError(`Failed to ${what}`);
    } finally {
      client.release();
    }
  }

  /** Outstanding liability at `range.to` (every ledger row up to then) and per-kind movement in the range. */
  async getGiftCardLiability(range: ReportRange): Promise<GiftCardLiabilityCents> {
    try {
      const outstanding = await this.pool.query(
        'SELECT COALESCE(SUM(amount_cents), 0) AS total FROM gift_card_ledger WHERE created_at <= to_timestamp($1 / 1000.0)',
        [range.to]
      );
      const rows = await this.pool.query(
        `SELECT kind, COALESCE(SUM(amount_cents), 0) AS total FROM gift_card_ledger
         WHERE created_at >= to_timestamp($1 / 1000.0) AND created_at <= to_timestamp($2 / 1000.0)
         GROUP BY kind`,
        [range.from, range.to]
      );
      return liabilityFromSums(
        Number(outstanding.rows[0].total),
        Object.fromEntries(rows.rows.map((r) => [String(r.kind), Number(r.total)]))
      );
    } catch (error) {
      logger.error('Error getting gift card liability:', error);
      throw new DatabaseError('Failed to get gift card liability');
    }
  }

  async listGiftCards(limit: number, offset: number): Promise<{ cards: GiftCard[]; total: number }> {
    try {
      const rows = await this.pool.query(`${GIFT_CARD_SELECT} ORDER BY c.created_at DESC, c.id LIMIT $1 OFFSET $2`, [limit, offset]);
      const total = await this.pool.query('SELECT COUNT(*) AS n FROM gift_cards');
      return { cards: rows.rows.map(toGiftCard), total: Number(total.rows[0].n) };
    } catch (error) {
      logger.error('Error listing gift cards:', error);
      throw new DatabaseError('Failed to list gift cards');
    }
  }

  // ---- Loyalty (T-26). Rules live in loyaltyLedger.ts so both adapters agree. ----

  async getLoyaltyProgram(): Promise<LoyaltyProgram | null> {
    try {
      const r = await this.pool.query(`${LOYALTY_PROGRAM_SELECT} WHERE is_active ORDER BY created_at LIMIT 1`);
      return r.rows[0] ? toLoyaltyProgram(r.rows[0]) : null;
    } catch (error) {
      logger.error('Error reading loyalty program:', error);
      throw new DatabaseError('Failed to read loyalty program');
    }
  }

  /** One program per store: updates the active one, or creates it. */
  async saveLoyaltyProgram(input: LoyaltyProgramInput): Promise<LoyaltyProgram> {
    return this.inTransaction('save loyalty program', async (client) => {
      const values = [input.name, input.description ?? null, input.pointsPerDollar, input.pointsRedemptionRate, input.minPointsRedemption, JSON.stringify(input.tiers)];
      const existing = await client.query('SELECT id FROM loyalty_programs WHERE is_active ORDER BY created_at LIMIT 1 FOR UPDATE');
      const returning = 'RETURNING id, name, description, points_per_dollar, points_redemption_rate, min_points_redemption, tiers, is_active';
      const r = existing.rows[0]
        ? await client.query(
            `UPDATE loyalty_programs SET name = $1, description = $2, points_per_dollar = $3, points_redemption_rate = $4,
               min_points_redemption = $5, tiers = $6::jsonb, updated_at = CURRENT_TIMESTAMP WHERE id = $7 ${returning}`,
            [...values, existing.rows[0].id]
          )
        : await client.query(
            `INSERT INTO loyalty_programs (name, description, points_per_dollar, points_redemption_rate, min_points_redemption, tiers)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb) ${returning}`,
            values
          );
      return toLoyaltyProgram(r.rows[0]);
    });
  }

  async getLoyaltyAccount(customerId: string): Promise<LoyaltyAccount | null> {
    try {
      const r = await this.pool.query(
        `SELECT cl.customer_id, cl.program_id, cl.current_points, cl.lifetime_points, cl.current_tier,
                EXTRACT(EPOCH FROM cl.last_earn_at) * 1000 AS last_earn_ms
           FROM customer_loyalty cl JOIN loyalty_programs p ON p.id = cl.program_id
          WHERE cl.customer_id = $1 AND p.is_active ORDER BY p.created_at LIMIT 1`,
        [customerId]
      );
      return r.rows[0] ? toLoyaltyAccount(r.rows[0]) : null;
    } catch (error) {
      logger.error('Error reading loyalty account:', error);
      throw new DatabaseError('Failed to read loyalty account');
    }
  }

  /** Posts one signed change atomically; the account row is locked so a balance can never go negative. */
  async applyLoyaltyPoints(change: LoyaltyPointsChange): Promise<LoyaltyBalance> {
    return this.inTransaction('apply loyalty points', (client) => applyLoyaltyPointsOnClient(client, change));
  }

  async getLoyaltyOrderTransactions(orderId: string): Promise<LoyaltyOrderTxn[]> {
    try {
      const r = await this.pool.query(
        `SELECT cl.customer_id, t.transaction_type, t.points, t.description
           FROM loyalty_transactions t JOIN customer_loyalty cl ON cl.id = t.customer_loyalty_id
          WHERE t.order_id = $1 ORDER BY t.created_at`,
        [orderId]
      );
      return r.rows.map(toLoyaltyOrderTxn);
    } catch (error) {
      logger.error('Error reading loyalty transactions:', error);
      throw new DatabaseError('Failed to read loyalty transactions');
    }
  }

  /** Accounts holding points whose last earn (or creation) is before `cutoffMs`. */
  async listIdleLoyaltyAccounts(cutoffMs: number): Promise<Array<{ customerId: string; points: number }>> {
    try {
      const r = await this.pool.query(
        `SELECT customer_id, current_points FROM customer_loyalty
          WHERE current_points > 0 AND COALESCE(last_earn_at, created_at) < $1`,
        [new Date(cutoffMs)]
      );
      return r.rows.map((row) => ({ customerId: row.customer_id, points: Number(row.current_points) }));
    } catch (error) {
      logger.error('Error listing idle loyalty accounts:', error);
      throw new DatabaseError('Failed to list idle loyalty accounts');
    }
  }

  async getExternalLoyaltyId(customerId: string): Promise<string | null> {
    try {
      const r = await this.pool.query('SELECT external_loyalty_id FROM customers WHERE id = $1', [customerId]);
      return r.rows[0]?.external_loyalty_id ?? null;
    } catch (error) {
      logger.error('Error reading external loyalty id:', error);
      throw new DatabaseError('Failed to read external loyalty id');
    }
  }

  async setExternalLoyaltyId(customerId: string, externalId: string | null): Promise<boolean> {
    try {
      const r = await this.pool.query('UPDATE customers SET external_loyalty_id = $1 WHERE id = $2', [externalId, customerId]);
      return (r.rowCount ?? 0) > 0;
    } catch (error) {
      logger.error('Error saving external loyalty id:', error);
      throw new DatabaseError('Failed to save external loyalty id');
    }
  }

  async getGiftCardHistory(id: string): Promise<GiftCardLedgerEntry[]> {
    try {
      const r = await this.pool.query(
        `SELECT id, kind, amount_cents, order_id, created_at FROM gift_card_ledger
         WHERE gift_card_id = $1 ORDER BY created_at DESC, id`,
        [id]
      );
      return r.rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        amountCents: Number(row.amount_cents),
        orderId: row.order_id ?? null,
        createdAt: new Date(row.created_at).getTime(),
      }));
    } catch (error) {
      logger.error('Error reading gift card history:', error);
      throw new DatabaseError('Failed to read gift card history');
    }
  }

  async getGiftCard(id: string): Promise<GiftCard | null> {
    try {
      const r = await this.pool.query(`${GIFT_CARD_SELECT} WHERE c.id = $1`, [id]);
      return r.rows[0] ? toGiftCard(r.rows[0]) : null;
    } catch (error) {
      logger.error('Error reading gift card:', error);
      throw new DatabaseError('Failed to read gift card');
    }
  }

  async findGiftCardByHash(codeHash: string): Promise<GiftCard | null> {
    try {
      const r = await this.pool.query(`${GIFT_CARD_SELECT} WHERE c.code_hash = $1 AND c.org_id = current_setting('app.org_id')::uuid`, [codeHash]);
      return r.rows[0] ? toGiftCard(r.rows[0]) : null;
    } catch (error) {
      logger.error('Error finding gift card:', error);
      throw new DatabaseError('Failed to find gift card');
    }
  }

  /** Issue on the caller's client (createOrder, for a card sold in a sale). */
  async issueGiftCardTx(client: PoolClient, input: NewGiftCard): Promise<GiftCard> {
    assertPositiveCents(input.amountCents);
    const ins = await client.query(
      'INSERT INTO gift_cards (code_hash, last4, expires_at) VALUES ($1, $2, $3) RETURNING id',
      [input.codeHash, input.last4, input.expiresAt === null ? null : new Date(input.expiresAt)]
    );
    const id = ins.rows[0].id as string;
    await insertGiftCardLedger(client, id, 'issue', input.amountCents, input.orderId ?? null, input.actorId);
    const card = await readGiftCard(client, id);
    await insertOutboxEvent(
      client,
      'gift_card.issued',
      giftCardEventPayload(card, { amountCents: input.amountCents, orderId: input.orderId ?? null })
    );
    return card;
  }

  async createGiftCard(input: NewGiftCard): Promise<GiftCard> {
    return this.inTransaction('issue gift card', (client) => this.issueGiftCardTx(client, input));
  }

  /**
   * Puts a refund back on the gift cards the sale was paid with (an `adjust` row each), never more
   * than each paid net of what was already put back. Refuses a card that is void or expired.
   */
  async refundToGiftCards(
    orderId: string,
    amountCents: number,
    actorId: string | null,
    nowMs: number
  ): Promise<Array<{ cardId: string; last4: string; amountCents: number }>> {
    return this.inTransaction('refund to gift card', async (client) => {
      const paid = await client.query(
        `SELECT reference AS card_id, SUM(amount_cents) AS paid FROM payments
         WHERE order_id = $1 AND method = 'gift_card' GROUP BY reference ORDER BY MIN(created_at), reference`,
        [orderId]
      );
      // Lock in id order, then read what has been put back, so two refunds on one sale queue.
      const ids: string[] = paid.rows.map((row) => String(row.card_id)).sort();
      const refs = new Map<string, GiftCardRef>();
      for (const id of ids) refs.set(id, await lockGiftCard(client, id));
      const capacities = [];
      for (const row of paid.rows) {
        const back = await client.query(
          `SELECT COALESCE(SUM(amount_cents), 0) AS back FROM gift_card_ledger
           WHERE gift_card_id = $1 AND order_id = $2 AND kind = 'adjust' AND amount_cents > 0`,
          [row.card_id, orderId]
        );
        capacities.push({ cardId: String(row.card_id), capacityCents: Number(row.paid) - Number(back.rows[0].back) });
      }
      const parts = allocateRefund(capacities, amountCents);
      for (const part of parts) {
        assertSpendable(refs.get(part.cardId) as GiftCardRef, nowMs);
        await insertGiftCardLedger(client, part.cardId, 'adjust', part.amountCents, orderId, actorId);
      }
      return parts.map((part) => ({ ...part, last4: (refs.get(part.cardId) as GiftCardRef).last4 }));
    });
  }

  async reloadGiftCard(id: string, amountCents: number, actorId: string | null, nowMs: number): Promise<GiftCard> {
    assertPositiveCents(amountCents);
    return this.inTransaction('reload gift card', async (client) => {
      assertSpendable(await lockGiftCard(client, id), nowMs);
      await insertGiftCardLedger(client, id, 'reload', amountCents, null, actorId);
      return readGiftCard(client, id);
    });
  }

  /**
   * Redeem on the caller's client, so checkout can do it inside the order transaction (T-20): the
   * redemption then commits or rolls back with the sale. Locks the card row, re-reads the balance
   * and refuses to go below zero.
   */
  async redeemGiftCardTx(client: PoolClient, input: GiftCardRedemption): Promise<GiftCard> {
    assertPositiveCents(input.amountCents);
    assertSpendable(await lockGiftCard(client, input.cardId), input.nowMs);
    assertCovers(await giftCardLedgerSum(client, input.cardId), input.amountCents);
    await insertGiftCardLedger(client, input.cardId, 'redeem', -input.amountCents, input.orderId, input.actorId);
    const card = await readGiftCard(client, input.cardId);
    await insertOutboxEvent(
      client,
      'gift_card.redeemed',
      giftCardEventPayload(card, { amountCents: input.amountCents, orderId: input.orderId })
    );
    return card;
  }

  async redeemGiftCard(input: GiftCardRedemption): Promise<GiftCard> {
    return this.inTransaction('redeem gift card', (client) => this.redeemGiftCardTx(client, input));
  }

  /** Only a card nobody has redeemed against; writes a `void` row for what is left. */
  async voidGiftCard(id: string, actorId: string | null): Promise<GiftCard> {
    return this.inTransaction('void gift card', async (client) => {
      const ref = await lockGiftCard(client, id);
      if (ref.status !== 'active') throw new ConflictError(`This gift card is ${ref.status}`, 'GIFT_CARD_NOT_ACTIVE');
      const redeemed = await client.query(
        "SELECT 1 FROM gift_card_ledger WHERE gift_card_id = $1 AND kind = 'redeem' LIMIT 1",
        [id]
      );
      if (redeemed.rows.length > 0) {
        throw new ConflictError('A gift card that has been redeemed cannot be voided', 'GIFT_CARD_REDEEMED');
      }
      const balance = await giftCardLedgerSum(client, id);
      if (balance > 0) await insertGiftCardLedger(client, id, 'void', -balance, null, actorId);
      await client.query("UPDATE gift_cards SET status = 'void' WHERE id = $1", [id]);
      const card = await readGiftCard(client, id);
      await insertOutboxEvent(client, 'gift_card.voided', giftCardEventPayload(card, { voidedCents: balance }));
      return card;
    });
  }

  /** Writes an `expire` row for the remaining balance of every active card past its date. */
  async expireGiftCards(nowMs: number): Promise<number> {
    return this.inTransaction('expire gift cards', async (client) => {
      const due = await client.query(
        "SELECT id FROM gift_cards WHERE status = 'active' AND expires_at <= $1 FOR UPDATE SKIP LOCKED",
        [new Date(nowMs)]
      );
      for (const row of due.rows) {
        const balance = await giftCardLedgerSum(client, row.id);
        if (balance > 0) await insertGiftCardLedger(client, row.id, 'expire', -balance, null, null);
        await client.query("UPDATE gift_cards SET status = 'expired' WHERE id = $1", [row.id]);
      }
      return due.rows.length;
    });
  }

  // ===== Invoices =====
  // Numbers come from invoice_counters, bumped by an upsert in the same transaction as the insert:
  // the upsert row-locks the counter until commit, so concurrent creators queue and a rolled-back
  // invoice gives its number back (sequential, gap-free). Payments and voids lock the invoice row
  // (FOR UPDATE) before reading paid_cents, so two payments cannot both fit in one balance.

  private async readInvoice(client: PoolClient, id: string, lock = false): Promise<Invoice | null> {
    const r = await client.query(`${INVOICE_SELECT} WHERE i.id = $1${lock ? ' FOR UPDATE OF i' : ''}`, [id]);
    return r.rows[0] ? invoiceFromRow(r.rows[0]) : null;
  }

  async createInvoice(input: NewInvoice): Promise<CreatedInvoice> {
    return this.inTransaction('create invoice', (client) => this.createInvoiceOn(client, input));
  }

  /** The body of createInvoice on the caller's transaction, so a renewal can bill atomically. */
  private async createInvoiceOn(client: PoolClient, input: NewInvoice): Promise<CreatedInvoice> {
    {
      const { source } = input;
      let customerId: string | null;
      let notes = input.notes;
      let totals: { subtotalCents: number; taxCents: number; totalCents: number };
      let quoteId: string | null = null;
      let quoteAccepted = false;

      if (source.kind === 'quote') {
        const q = await client.query(
          `SELECT id, customer_id, status, notes, subtotal_cents, tax_total_cents, total_cents, expires_at
           FROM quotes WHERE id = $1 FOR UPDATE`,
          [source.quoteId]
        );
        if (!q.rows[0]) throw new NotFoundError('Quote');
        const existing = await client.query('SELECT 1 FROM invoices WHERE quote_id = $1', [source.quoteId]);
        if (existing.rows.length > 0) {
          throw new ConflictError('This quote has already been invoiced', 'QUOTE_ALREADY_INVOICED');
        }
        const quote = quoteForInvoice(q.rows[0], input.nowMs);
        customerId = quote.customerId;
        notes = notes ?? quote.notes;
        totals = quote;
        quoteId = source.quoteId;
        quoteAccepted = quote.status !== 'accepted';
      } else {
        assertInvoiceable(source.totalCents);
        customerId = source.customerId;
        totals = source;
      }

      const counter = await client.query(
        `INSERT INTO invoice_counters (org_id, next_number) VALUES ($1, 2)
         ON CONFLICT (org_id) DO UPDATE SET next_number = invoice_counters.next_number + 1
         RETURNING next_number - 1 AS number`,
        [currentOrgId()]
      );
      const created = await client.query(
        `INSERT INTO invoices (org_id, number, customer_id, quote_id, status, issue_date, due_date,
                               subtotal_cents, tax_cents, total_cents, notes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [
          currentOrgId(), counter.rows[0].number, customerId, quoteId, input.status, input.issueDate, input.dueDate,
          totals.subtotalCents, totals.taxCents, totals.totalCents, notes, input.actorId,
        ]
      );
      const id: string = created.rows[0].id;

      if (source.kind === 'quote') {
        // Copied in SQL from the locked quote's own frozen cents, so nothing is repriced or rounded.
        await client.query(
          `INSERT INTO invoice_lines (org_id, invoice_id, position, service_id, product_id, variant_id,
                                      modifier_option_ids, notes, description, quantity, unit_price_cents, line_total_cents)
           SELECT $1::uuid, $2::uuid, ROW_NUMBER() OVER (), qi.service_id, qi.product_id, qi.variant_id,
                  qi.modifier_option_ids, qi.notes, qi.description, qi.quantity, qi.unit_price_cents, qi.line_total_cents
           FROM quote_items qi WHERE qi.quote_id = $3`,
          [currentOrgId(), id, source.quoteId]
        );
        if (quoteAccepted) await client.query("UPDATE quotes SET status = 'accepted' WHERE id = $1", [source.quoteId]);
      } else {
        for (const [position, line] of source.lines.entries()) {
          await client.query(
            `INSERT INTO invoice_lines (org_id, invoice_id, position, service_id, product_id, variant_id,
                                        modifier_option_ids, notes, description, quantity, unit_price_cents, line_total_cents)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [currentOrgId(), id, position + 1, ...invoiceLineColumns(line)]
          );
        }
      }

      const invoice = (await this.readInvoice(client, id)) as Invoice;
      await insertOutboxEvent(client, 'invoice.created', invoiceEventPayload(invoice));
      if (quoteId && quoteAccepted) {
        await insertOutboxEvent(client, 'quote.accepted', {
          id: quoteId, customerId, invoiceId: id, totalCents: invoice.totalCents,
        });
      }
      return { invoice: await this.loadInvoiceDetail(client, invoice), quoteAccepted };
    }
  }

  private async loadInvoiceDetail(q: Pick<PoolClient, 'query'>, invoice: Invoice): Promise<InvoiceDetail> {
    const lines = await q.query('SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [invoice.id]);
    const payments = await q.query('SELECT * FROM invoice_payments WHERE invoice_id = $1 ORDER BY created_at, id', [invoice.id]);
    return { ...invoice, lines: lines.rows.map(invoiceLineFromRow), payments: payments.rows.map(invoicePaymentFromRow) };
  }

  async getInvoice(id: string): Promise<InvoiceDetail | null> {
    try {
      const r = await this.pool.query(`${INVOICE_SELECT} WHERE i.id = $1`, [id]);
      return r.rows[0] ? await this.loadInvoiceDetail(this.pool, invoiceFromRow(r.rows[0])) : null;
    } catch (error) {
      logger.error('Error reading invoice:', error);
      throw new DatabaseError('Failed to read invoice');
    }
  }

  async listInvoices(filter: InvoiceListFilter, limit: number, offset: number): Promise<{ invoices: Invoice[]; total: number }> {
    try {
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.status) where.push(`i.status = $${params.push(filter.status)}`);
      if (filter.customerId) where.push(`i.customer_id = $${params.push(filter.customerId)}`);
      if (filter.number) where.push(`i.number = $${params.push(filter.number)}`);
      const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
      const rows = await this.pool.query(
        `${INVOICE_SELECT}${clause} ORDER BY i.number DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      );
      const total = await this.pool.query(`SELECT COUNT(*) AS n FROM invoices i${clause}`, params);
      return { invoices: rows.rows.map(invoiceFromRow), total: Number(total.rows[0].n) };
    } catch (error) {
      logger.error('Error listing invoices:', error);
      throw new DatabaseError('Failed to list invoices');
    }
  }

  async recordInvoicePayment(input: NewInvoicePayment): Promise<RecordedInvoicePayment> {
    return this.inTransaction('record invoice payment', async (client) => {
      const before = await this.readInvoice(client, input.invoiceId, true);
      if (!before) throw new NotFoundError('Invoice');
      assertPayable(before, input.amountCents);
      const inserted = await client.query(
        `INSERT INTO invoice_payments (org_id, invoice_id, method, amount_cents, reference, register_id, drawer_session_id, recorded_by, tender_type_id, tender_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [currentOrgId(), input.invoiceId, input.method, input.amountCents, input.reference, input.registerId, input.drawerSessionId, input.actorId, input.tenderTypeId ?? null, input.tenderName ?? null]
      );
      const paidCents = before.paidCents + input.amountCents;
      const status = statusAfterPayment(before.totalCents, paidCents);
      await client.query('UPDATE invoices SET paid_cents = $2, status = $3 WHERE id = $1', [input.invoiceId, paidCents, status]);
      const invoice = (await this.readInvoice(client, input.invoiceId)) as Invoice;
      const paidInFull = status === 'paid';
      if (paidInFull) await insertOutboxEvent(client, 'invoice.paid', invoiceEventPayload(invoice));
      return { invoice, payment: invoicePaymentFromRow(inserted.rows[0]), paidInFull };
    });
  }

  /** Only an invoice with no payments; void is final. */
  async voidInvoice(id: string): Promise<Invoice> {
    return this.inTransaction('void invoice', async (client) => {
      const before = await this.readInvoice(client, id, true);
      if (!before) throw new NotFoundError('Invoice');
      const count = await client.query('SELECT COUNT(*) AS n FROM invoice_payments WHERE invoice_id = $1', [id]);
      assertVoidable(before, Number(count.rows[0].n));
      await client.query("UPDATE invoices SET status = 'void' WHERE id = $1", [id]);
      const invoice = (await this.readInvoice(client, id)) as Invoice;
      await insertOutboxEvent(client, 'invoice.voided', invoiceEventPayload(invoice));
      return invoice;
    });
  }

  /** One statement, so it is idempotent and cannot race a payment: the row lock re-checks the balance. */
  async markInvoicesOverdue(today: string): Promise<number> {
    try {
      const r = await this.pool.query(
        `UPDATE invoices SET status = 'overdue'
         WHERE status IN ('sent', 'partly_paid') AND due_date < $1::date AND paid_cents < total_cents
         RETURNING id`,
        [today]
      );
      return r.rows.length;
    } catch (error) {
      logger.error('Error marking invoices overdue:', error);
      throw new DatabaseError('Failed to mark invoices overdue');
    }
  }

  /** Draft to sent in one statement, so it cannot overwrite a payment's status. False when it was not a draft. */
  async markInvoiceSent(id: string): Promise<boolean> {
    try {
      const r = await this.pool.query("UPDATE invoices SET status = 'sent' WHERE id = $1 AND status = 'draft' RETURNING id", [id]);
      return r.rows.length > 0;
    } catch (error) {
      logger.error('Error marking invoice sent:', error);
      throw new DatabaseError('Failed to mark invoice sent');
    }
  }

  /** Open invoices (not void, not paid, balance above zero) issued by `asOf`, bucketed by days past due. */
  async getArAging(asOf: string): Promise<ArAging> {
    try {
      const r = await this.pool.query(
        `SELECT i.id, i.number, i.customer_id, c.name AS customer_name, i.due_date::text AS due_date,
                (i.total_cents - i.paid_cents) AS balance_cents
         FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
         WHERE i.status NOT IN ('draft', 'void', 'paid') AND i.total_cents > i.paid_cents AND i.issue_date <= $1::date`,
        [asOf]
      );
      return buildArAging(r.rows.map(openInvoiceFromRow), asOf);
    } catch (error) {
      logger.error('Error getting AR aging:', error);
      throw new DatabaseError('Failed to get AR aging');
    }
  }

  // ===== Accounting =====

  async getJournalFacts(fromMs: number, toMs: number): Promise<JournalFact[]> {
    try {
      const sql = journalFactsSql({
        ts: (col) => `CAST(EXTRACT(EPOCH FROM ${col}) * 1000 AS BIGINT)`,
        within: (col) => `${col} >= to_timestamp($1 / 1000.0) AND ${col} < to_timestamp($2 / 1000.0)`,
      });
      const r = await this.pool.query(sql, [fromMs, toMs]);
      return r.rows.map((row) => ({
        ts: Number(row.ts), kind: row.kind as JournalFactKind, ref: String(row.ref), cents: Number(row.cents), campaign: String(row.campaign ?? ''),
      }));
    } catch (error) {
      logger.error('Error reading journal facts:', error);
      throw new DatabaseError('Failed to read journal facts');
    }
  }

  async listAccountMappings(): Promise<AccountMapping[]> {
    try {
      const r = await this.pool.query('SELECT id, source_kind, source_id, account_ref FROM account_mappings ORDER BY source_kind, source_id NULLS FIRST');
      return r.rows.map(mappingFromRow);
    } catch (error) {
      logger.error('Error listing account mappings:', error);
      throw new DatabaseError('Failed to list account mappings');
    }
  }

  async setAccountMapping(sourceKind: string, sourceId: string | null, accountRef: string): Promise<AccountMapping> {
    try {
      const updated = await this.pool.query(
        `UPDATE account_mappings SET account_ref = $3
         WHERE source_kind = $1 AND source_id IS NOT DISTINCT FROM $2::text
         RETURNING id, source_kind, source_id, account_ref`,
        [sourceKind, sourceId, accountRef]
      );
      if (updated.rows[0]) return mappingFromRow(updated.rows[0]);
      const r = await this.pool.query(
        `INSERT INTO account_mappings (source_kind, source_id, account_ref) VALUES ($1, $2, $3)
         RETURNING id, source_kind, source_id, account_ref`,
        [sourceKind, sourceId, accountRef]
      );
      return mappingFromRow(r.rows[0]);
    } catch (error) {
      logger.error('Error saving account mapping:', error);
      throw new DatabaseError('Failed to save account mapping');
    }
  }

  // ===== Tender types (T-68) =====

  async listTenderTypes(): Promise<TenderType[]> {
    try {
      const r = await this.pool.query(`SELECT ${TENDER_TYPE_COLUMNS} FROM tender_types ORDER BY sort_order, lower(name)`);
      return r.rows.map(tenderTypeFromRow);
    } catch (error) {
      logger.error('Error listing tender types:', error);
      throw new DatabaseError('Failed to list tender types');
    }
  }

  /** Row-level security hides another org's type, so it reads as missing here. */
  async getTenderType(id: string): Promise<TenderType | null> {
    try {
      const r = await this.pool.query(`SELECT ${TENDER_TYPE_COLUMNS} FROM tender_types WHERE id = $1`, [id]);
      return r.rows[0] ? tenderTypeFromRow(r.rows[0]) : null;
    } catch (error) {
      logger.error('Error reading tender type:', error);
      throw new DatabaseError('Failed to read tender type');
    }
  }

  async createTenderType(input: NewTenderType): Promise<TenderType> {
    try {
      const r = await this.pool.query(
        `INSERT INTO tender_types (name, enabled, sort_order, reference_mode, reference_label, cashier_note)
         VALUES ($1, $2, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM tender_types), $3, $4, $5)
         RETURNING ${TENDER_TYPE_COLUMNS}`,
        [input.name, input.enabled, input.referenceMode, input.referenceLabel, input.cashierNote ?? null]
      );
      return tenderTypeFromRow(r.rows[0]);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictError('A payment type with that name already exists');
      logger.error('Error creating tender type:', error);
      throw new DatabaseError('Failed to create tender type');
    }
  }

  async updateTenderType(id: string, patch: TenderTypePatch): Promise<TenderType | null> {
    const sets = tenderTypePatchColumns(patch);
    if (sets.length === 0) return this.getTenderType(id);
    try {
      const r = await this.pool.query(
        `UPDATE tender_types SET ${sets.map(([column], i) => `${column} = $${i + 2}`).join(', ')}
         WHERE id = $1 RETURNING ${TENDER_TYPE_COLUMNS}`,
        [id, ...sets.map(([, value]) => value)]
      );
      return r.rows[0] ? tenderTypeFromRow(r.rows[0]) : null;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictError('A payment type with that name already exists');
      logger.error('Error updating tender type:', error);
      throw new DatabaseError('Failed to update tender type');
    }
  }

  async deleteTenderType(id: string): Promise<TenderTypeDeletion> {
    try {
      const r = await this.pool.query(
        'DELETE FROM tender_types t WHERE t.id = $1 AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.tender_type_id = t.id) AND NOT EXISTS (SELECT 1 FROM invoice_payments ip WHERE ip.tender_type_id = t.id) RETURNING t.id',
        [id]
      );
      if (r.rows.length > 0) return 'deleted';
      return (await this.getTenderType(id)) ? 'in_use' : 'missing';
    } catch (error) {
      logger.error('Error deleting tender type:', error);
      throw new DatabaseError('Failed to delete tender type');
    }
  }

  /** What a drawer session took, by tender (register sales since it opened, plus invoice payments taken on it); a custom tender by the name it was rung under. */
  async getDrawerTenderTotals(sessionId: string): Promise<TenderTotal[]> {
    try {
      const r = await this.pool.query(
        `SELECT MAX(glabel) AS name, COUNT(*) AS count, SUM(cents) AS cents
         FROM (
           SELECT ${TENDER_GROUP_SQL.key} AS gkey, ${TENDER_GROUP_SQL.label} AS glabel, p.amount_cents AS cents
           FROM cash_drawer_sessions s
           JOIN payments p ON p.register_id = s.register_id AND p.created_at >= s.opened_at
                          AND (s.closed_at IS NULL OR p.created_at <= s.closed_at)
           WHERE s.id = $1
           UNION ALL
           SELECT ${TENDER_GROUP_SQL.key} AS gkey, ${TENDER_GROUP_SQL.label} AS glabel, p.amount_cents AS cents
           FROM invoice_payments p
           WHERE p.drawer_session_id = $1
         ) t
         GROUP BY gkey ORDER BY 3 DESC, 1`,
        [sessionId]
      );
      return r.rows.map((row) => ({ name: String(row.name), count: Number(row.count), amountCents: Number(row.cents) }));
    } catch (error) {
      logger.error('Error reading drawer tender totals:', error);
      throw new DatabaseError('Failed to read drawer tender totals');
    }
  }

  async deleteAccountMapping(id: string): Promise<boolean> {
    try {
      const r = await this.pool.query('DELETE FROM account_mappings WHERE id = $1 RETURNING id', [id]);
      return r.rows.length > 0;
    } catch (error) {
      logger.error('Error deleting account mapping:', error);
      throw new DatabaseError('Failed to delete account mapping');
    }
  }

  async recordAccountingSync(input: AccountingSync): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO accounting_sync_log (provider, business_date, status, external_ref, error)
         VALUES ($1, $2::date, $3, $4, $5)
         ON CONFLICT (org_id, provider, business_date)
         DO UPDATE SET status = EXCLUDED.status, external_ref = EXCLUDED.external_ref, error = EXCLUDED.error`,
        [input.provider, input.businessDate, input.status, input.externalRef, input.error]
      );
    } catch (error) {
      logger.error('Error recording accounting sync:', error);
      throw new DatabaseError('Failed to record accounting sync');
    }
  }

  async listAccountingSyncs(provider: string): Promise<AccountingSync[]> {
    try {
      const r = await this.pool.query(
        `SELECT provider, business_date::text AS business_date, status, external_ref, error
         FROM accounting_sync_log WHERE provider = $1 ORDER BY business_date`,
        [provider]
      );
      return r.rows.map(syncFromRow);
    } catch (error) {
      logger.error('Error listing accounting syncs:', error);
      throw new DatabaseError('Failed to list accounting syncs');
    }
  }

  async getAccountingConnection(provider: string): Promise<AccountingConnection | null> {
    try {
      const r = await this.pool.query(`SELECT ${CONNECTION_COLUMNS} FROM accounting_connections WHERE provider = $1`, [provider]);
      return r.rows[0] ? connectionFromRow(r.rows[0]) : null;
    } catch (error) {
      logger.error('Error reading accounting connection:', error);
      throw new DatabaseError('Failed to read accounting connection');
    }
  }

  async saveAccountingConnection(c: AccountingConnection): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO accounting_connections (${CONNECTION_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (org_id, provider) DO UPDATE SET credentials = EXCLUDED.credentials, realm_id = EXCLUDED.realm_id,
           environment = EXCLUDED.environment, connect_nonce = EXCLUDED.connect_nonce,
           connect_expires_at = EXCLUDED.connect_expires_at, connected_at = EXCLUDED.connected_at`,
        [c.provider, c.credentials, c.realmId, c.environment, c.connectNonce, c.connectExpiresAt, c.connectedAt]
      );
    } catch (error) {
      logger.error('Error saving accounting connection:', error);
      throw new DatabaseError('Failed to save accounting connection');
    }
  }

  /** Spends the OAuth nonce: true for exactly one caller, and only before it expires. */
  async consumeConnectNonce(provider: string, nonce: string, nowMs: number): Promise<boolean> {
    try {
      const r = await this.pool.query(
        `UPDATE accounting_connections SET connect_nonce = NULL
         WHERE provider = $1 AND connect_nonce = $2 AND connect_expires_at > $3::bigint RETURNING id`,
        [provider, nonce, nowMs]
      );
      return r.rows.length > 0;
    } catch (error) {
      logger.error('Error spending accounting connect nonce:', error);
      throw new DatabaseError('Failed to spend accounting connect nonce');
    }
  }

  async deleteAccountingConnection(provider: string): Promise<void> {
    try {
      await this.pool.query('DELETE FROM accounting_connections WHERE provider = $1', [provider]);
    } catch (error) {
      logger.error('Error deleting accounting connection:', error);
      throw new DatabaseError('Failed to delete accounting connection');
    }
  }

  // ===== Memberships =====
  // A renewal inserts its (subscription, period) row, the invoice and the move to the next period in one
  // transaction, under the subscription's row lock: the unique key plus the locked re-check mean two runs
  // can never bill the same period twice.

  async listMembershipPlans(): Promise<MembershipPlan[]> {
    try {
      const r = await this.pool.query(`${PLAN_SELECT} ORDER BY name, id`);
      return r.rows.map(planFromRow);
    } catch (error) {
      logger.error('Error listing membership plans:', error);
      throw new DatabaseError('Failed to list membership plans');
    }
  }

  async getMembershipPlan(id: string): Promise<MembershipPlan | null> {
    try {
      const r = await this.pool.query(`${PLAN_SELECT} WHERE id = $1`, [id]);
      return r.rows[0] ? planFromRow(r.rows[0]) : null;
    } catch (error) {
      logger.error('Error reading membership plan:', error);
      throw new DatabaseError('Failed to read membership plan');
    }
  }

  async createMembershipPlan(input: NewMembershipPlan): Promise<MembershipPlan> {
    try {
      const r = await this.pool.query(
        `INSERT INTO membership_plans (name, price_cents, "interval", benefits, active)
         VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING id`,
        [input.name, input.priceCents, input.interval, JSON.stringify(input.benefits), input.active]
      );
      return (await this.getMembershipPlan(r.rows[0].id)) as MembershipPlan;
    } catch (error) {
      logger.error('Error creating membership plan:', error);
      throw new DatabaseError('Failed to create membership plan');
    }
  }

  async updateMembershipPlan(id: string, patch: Partial<NewMembershipPlan>): Promise<MembershipPlan | null> {
    try {
      const r = await this.pool.query(
        `UPDATE membership_plans SET name = COALESCE($2, name), price_cents = COALESCE($3::bigint, price_cents),
           "interval" = COALESCE($4, "interval"), benefits = COALESCE($5::jsonb, benefits), active = COALESCE($6::boolean, active)
         WHERE id = $1 RETURNING id`,
        [id, patch.name ?? null, patch.priceCents ?? null, patch.interval ?? null,
         patch.benefits ? JSON.stringify(patch.benefits) : null, patch.active ?? null]
      );
      return r.rows[0] ? await this.getMembershipPlan(id) : null;
    } catch (error) {
      logger.error('Error updating membership plan:', error);
      throw new DatabaseError('Failed to update membership plan');
    }
  }

  async createSubscription(input: NewSubscription): Promise<Subscription> {
    try {
      const r = await this.pool.query(
        `INSERT INTO subscriptions (customer_id, plan_id, current_period_start, next_renewal_at)
         VALUES ($1, $2, $3::date, $3::date) RETURNING id`,
        [input.customerId, input.planId, input.startDate]
      );
      return (await this.getSubscription(r.rows[0].id)) as Subscription;
    } catch (error) {
      logger.error('Error creating subscription:', error);
      throw new DatabaseError('Failed to create subscription');
    }
  }

  private async readSubscription(q: Pick<PoolClient, 'query'>, id: string): Promise<Subscription | null> {
    const r = await q.query(`${SUBSCRIPTION_SELECT} WHERE s.id = $1`, [id]);
    return r.rows[0] ? subscriptionFromRow(r.rows[0]) : null;
  }

  async getSubscription(id: string): Promise<Subscription | null> {
    try {
      return await this.readSubscription(this.pool, id);
    } catch (error) {
      logger.error('Error reading subscription:', error);
      throw new DatabaseError('Failed to read subscription');
    }
  }

  async listSubscriptions(filter: SubscriptionFilter): Promise<Subscription[]> {
    try {
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.customerId) where.push(`s.customer_id = $${params.push(filter.customerId)}`);
      if (filter.status) where.push(`s.status = $${params.push(filter.status)}`);
      const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
      const r = await this.pool.query(`${SUBSCRIPTION_SELECT}${clause} ORDER BY s.created_at DESC, s.id`, params);
      return r.rows.map(subscriptionFromRow);
    } catch (error) {
      logger.error('Error listing subscriptions:', error);
      throw new DatabaseError('Failed to list subscriptions');
    }
  }

  /** Null when the subscription is not in one of `change.from`; the event is queued in the same transaction. */
  async changeSubscriptionStatus(id: string, change: SubscriptionStatusChange): Promise<Subscription | null> {
    return this.inTransaction('change subscription status', async (client) => {
      const u = await client.query(
        `UPDATE subscriptions SET status = $2, next_renewal_at = COALESCE($3::date, next_renewal_at)
         WHERE id = $1 AND status = ANY($4::text[]) RETURNING id`,
        [id, change.to, change.nextRenewalAt ?? null, change.from]
      );
      if (!u.rows[0]) return null;
      const sub = (await this.readSubscription(client, id)) as Subscription;
      if (change.event) await insertOutboxEvent(client, change.event, subscriptionEventPayload(sub));
      return sub;
    });
  }

  /** Null when the period is not due any more (already billed, paused, cancelled): nothing is written. */
  async renewSubscription(input: SubscriptionRenewal): Promise<RenewedSubscription | null> {
    return this.inTransaction('renew subscription', async (client) => {
      const locked = await client.query(
        "SELECT id FROM subscriptions WHERE id = $1 AND status = 'active' AND next_renewal_at = $2::date FOR UPDATE",
        [input.subscriptionId, input.periodStart]
      );
      if (!locked.rows[0]) return null;
      const renewal = await client.query(
        `INSERT INTO subscription_renewals (subscription_id, period_start) VALUES ($1, $2::date)
         ON CONFLICT ON CONSTRAINT subscription_renewals_period DO NOTHING RETURNING id`,
        [input.subscriptionId, input.periodStart]
      );
      if (!renewal.rows[0]) return null;
      const { invoice } = await this.createInvoiceOn(client, input.invoice);
      await client.query('UPDATE subscription_renewals SET invoice_id = $2 WHERE id = $1', [renewal.rows[0].id, invoice.id]);
      await client.query(
        'UPDATE subscriptions SET current_period_start = $2::date, next_renewal_at = $3::date WHERE id = $1',
        [input.subscriptionId, input.periodStart, input.nextRenewalAt]
      );
      const subscription = (await this.readSubscription(client, input.subscriptionId)) as Subscription;
      const credit = subscription.benefits.prepaidCreditCents ?? 0;
      if (credit > 0) {
        // The renewal row above is already unique per period; the partial unique index backs it up.
        await client.query(
          `INSERT INTO membership_credit_ledger (subscription_id, kind, amount_cents, period_start)
           VALUES ($1::uuid, 'grant', $2::bigint, $3::date) ON CONFLICT DO NOTHING`,
          [input.subscriptionId, credit, input.periodStart]
        );
      }
      await insertOutboxEvent(client, 'subscription.renewed', subscriptionEventPayload(subscription, {
        invoiceId: invoice.id, totalCents: invoice.totalCents,
      }));
      return { invoice, subscription };
    });
  }

  /** Stores the processor references and sets the payment mode to match; null when cancelled or unknown. */
  async setSubscriptionCard(id: string, card: SubscriptionCard): Promise<Subscription | null> {
    try {
      const r = await this.pool.query(
        `UPDATE subscriptions SET stripe_customer_ref = $2::text, card_token_ref = $3::text,
           payment_mode = CASE WHEN $3::text IS NULL THEN 'manual' ELSE 'card' END
         WHERE id = $1 AND status <> 'cancelled' RETURNING id`,
        [id, card.customerRef, card.paymentMethodRef]
      );
      return r.rows[0] ? await this.getSubscription(id) : null;
    } catch (error) {
      logger.error('Error saving subscription card:', error);
      throw new DatabaseError('Failed to save subscription card');
    }
  }

  /** True for the one caller that records `key`; a repeat of the same key is false, so a message goes out once. */
  async claimSubscriptionReminder(id: string, key: string): Promise<boolean> {
    try {
      const r = await this.pool.query(
        'UPDATE subscriptions SET last_reminder = $2 WHERE id = $1 AND last_reminder IS DISTINCT FROM $2 RETURNING id',
        [id, key]
      );
      return r.rows.length > 0;
    } catch (error) {
      logger.error('Error claiming subscription reminder:', error);
      throw new DatabaseError('Failed to claim subscription reminder');
    }
  }

  /** What a subscription has already taken free in a period, per product. */
  async listBenefitUsage(subscriptionId: string, periodStart: string): Promise<Array<{ productId: string; qty: number }>> {
    try {
      const r = await this.pool.query(
        'SELECT product_id, qty FROM membership_benefit_usage WHERE subscription_id = $1::uuid AND period_start = $2::date',
        [subscriptionId, periodStart]
      );
      return r.rows.map((row) => ({ productId: String(row.product_id), qty: Number(row.qty) }));
    } catch (error) {
      logger.error('Error listing membership benefit usage:', error);
      throw new DatabaseError('Failed to list membership benefit usage');
    }
  }

  /** Prepaid credit left on a subscription: the sum of its ledger, in cents. */
  async getMembershipCreditCents(subscriptionId: string): Promise<number> {
    try {
      const r = await this.pool.query(
        'SELECT COALESCE(SUM(amount_cents), 0)::bigint AS cents FROM membership_credit_ledger WHERE subscription_id = $1::uuid',
        [subscriptionId]
      );
      return Number(r.rows[0].cents);
    } catch (error) {
      logger.error('Error reading membership credit:', error);
      throw new DatabaseError('Failed to read membership credit');
    }
  }

  /**
   * Adds to the period's usage only while it stays within the limit. The upsert's WHERE is evaluated
   * after the row lock, so two sales racing for the last free item serialise and the loser matches nothing.
   */
  private async recordBenefitUseTx(client: PoolClient, use: BenefitUse): Promise<void> {
    const r = await client.query(
      `INSERT INTO membership_benefit_usage (subscription_id, period_start, product_id, qty)
       SELECT $1::uuid, $2::date, $3::uuid, $4::int WHERE $4::int <= $5::int
       ON CONFLICT ON CONSTRAINT membership_benefit_usage_key
       DO UPDATE SET qty = membership_benefit_usage.qty + EXCLUDED.qty
       WHERE membership_benefit_usage.qty + EXCLUDED.qty <= $5::int
       RETURNING qty`,
      [use.subscriptionId, use.periodStart, use.productId, use.qty, use.limit]
    );
    if (r.rowCount === 0) {
      throw new ConflictError('A free membership item was already used; price the cart again', 'MEMBERSHIP_BENEFIT_LIMIT');
    }
  }

  /** Spends prepaid credit under the subscription's row lock, so concurrent sales cannot overdraw it. */
  private async spendMembershipCreditTx(
    client: PoolClient,
    input: { subscriptionId: string; amountCents: number; orderId: string }
  ): Promise<void> {
    const locked = await client.query(
      "SELECT id FROM subscriptions WHERE id = $1::uuid AND status = 'active' FOR UPDATE",
      [input.subscriptionId]
    );
    if (!locked.rows[0]) throw new ValidationError('That membership is not active');
    const balance = await client.query(
      'SELECT COALESCE(SUM(amount_cents), 0)::bigint AS cents FROM membership_credit_ledger WHERE subscription_id = $1::uuid',
      [input.subscriptionId]
    );
    if (Number(balance.rows[0].cents) < input.amountCents) {
      throw new ValidationError('The membership credit does not cover that amount');
    }
    await client.query(
      `INSERT INTO membership_credit_ledger (subscription_id, kind, amount_cents, order_id)
       VALUES ($1::uuid, 'spend', $2::bigint, $3::uuid)`,
      [input.subscriptionId, -input.amountCents, input.orderId]
    );
  }

  /** The credit a sale was paid with and how much of it earlier returns already put back; null when none was used. */
  async getMembershipCreditRefundRoom(orderId: string, excludeReturnId?: string): Promise<CreditRefundRoom | null> {
    try {
      return await this.creditRefundRoom(this.pool, orderId, excludeReturnId);
    } catch (error) {
      logger.error('Error reading membership credit refund room:', error);
      throw new DatabaseError('Failed to read membership credit refund room');
    }
  }

  private async creditRefundRoom(q: Pick<PoolClient, 'query'>, orderId: string, excludeReturnId?: string): Promise<CreditRefundRoom | null> {
    const paid = await q.query(
      `SELECT reference, SUM(amount_cents)::bigint AS cents FROM payments
       WHERE order_id = $1::uuid AND method = 'membership_credit' GROUP BY reference`,
      [orderId]
    );
    if (!paid.rows[0]) return null;
    const refunded = await q.query(
      `SELECT COALESCE(SUM(amount_cents), 0)::bigint AS cents FROM membership_credit_ledger
       WHERE order_id = $1::uuid AND kind = 'refund' AND return_id IS DISTINCT FROM $2::uuid`,
      [orderId, excludeReturnId ?? null]
    );
    return { subscriptionId: String(paid.rows[0].reference), paidCents: Number(paid.rows[0].cents), refundedCents: Number(refunded.rows[0].cents) };
  }

  /**
   * Gives a settled return's membership benefits back, once: free units return to the subscription's
   * usage while the sale's period is still current, and `creditCents` (capped at the credit still
   * unrefunded) goes back on the ledger as a `refund` row linked to the return. The claim on
   * returns.benefits_restored makes a repeat call a no-op.
   */
  async restoreMembershipBenefitsForReturn(returnId: string, creditCents: number): Promise<BenefitRestoreResult> {
    return this.inTransaction('restore membership benefits', async (client) => {
      const claim = await client.query(
        `UPDATE returns SET benefits_restored = '[]'::jsonb WHERE id = $1::uuid AND benefits_restored IS NULL RETURNING original_order_id`,
        [returnId]
      );
      const result: BenefitRestoreResult = { restoredUnits: 0, creditCents: 0 };
      if (!claim.rows[0]) return result;
      const orderId = String(claim.rows[0].original_order_id);

      const order = await client.query('SELECT membership_use FROM orders WHERE id = $1::uuid', [orderId]);
      const uses = (order.rows[0]?.membership_use as BenefitUse[] | null) ?? [];
      if (uses.length > 0) {
        const returned = await client.query(
          'SELECT product_id, SUM(return_quantity)::int AS qty FROM return_items WHERE return_id = $1::uuid GROUP BY product_id',
          [returnId]
        );
        const prior = await client.query(
          'SELECT benefits_restored FROM returns WHERE original_order_id = $1::uuid AND id <> $2::uuid AND benefits_restored IS NOT NULL',
          [orderId, returnId]
        );
        const plan = planBenefitRestore(
          uses,
          new Map(returned.rows.map((r) => [String(r.product_id), Number(r.qty)])),
          sumClaimed(prior.rows.map((r) => r.benefits_restored))
        );
        await client.query('UPDATE returns SET benefits_restored = $1::jsonb WHERE id = $2::uuid', [JSON.stringify(plan), returnId]);
        for (const use of plan) {
          const sub = await client.query('SELECT CAST(current_period_start AS TEXT) AS period FROM subscriptions WHERE id = $1::uuid', [use.subscriptionId]);
          if (sub.rows[0]?.period !== use.periodStart) continue; // an old period is not reopened
          await client.query(
            `UPDATE membership_benefit_usage SET qty = GREATEST(qty - $4::int, 0)
             WHERE subscription_id = $1::uuid AND period_start = $2::date AND product_id = $3::uuid`,
            [use.subscriptionId, use.periodStart, use.productId, use.qty]
          );
          result.restoredUnits += use.qty;
        }
      }

      if (creditCents > 0) {
        const room = await this.creditRefundRoom(client, orderId);
        const cents = room ? Math.min(creditCents, room.paidCents - room.refundedCents) : 0;
        if (room && cents > 0) {
          await client.query(
            `INSERT INTO membership_credit_ledger (subscription_id, kind, amount_cents, order_id, return_id)
             VALUES ($1::uuid, 'refund', $2::bigint, $3::uuid, $4::uuid)`,
            [room.subscriptionId, cents, orderId, returnId]
          );
          result.creditCents = cents;
        }
      }
      return result;
    });
  }

  // ===== Vendors, purchase orders and receiving =====
  // PO numbers come from po_counters (the invoice_counters upsert). Every change after creation
  // locks the PO row (FOR UPDATE) first, so two receives of the same PO queue: the second reads the
  // first's qty_received and cannot over-receive. The stock add rides in the same transaction.

  async createVendor(input: NewVendor): Promise<Vendor> {
    return this.inTransaction('create vendor', async (client) => {
      const r = await client.query(
        `INSERT INTO vendors (org_id, name, email, phone, external_source, external_id)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [currentOrgId(), input.name, input.email ?? null, input.phone ?? null, input.externalSource ?? null, input.externalId ?? null]
      );
      return vendorFromRow(r.rows[0]);
    });
  }

  async updateVendor(id: string, patch: Partial<NewVendor>): Promise<Vendor | null> {
    return this.inTransaction('update vendor', async (client) => {
      const current = await client.query('SELECT * FROM vendors WHERE id = $1 FOR UPDATE', [id]);
      if (!current.rows[0]) return null;
      const merged = { ...vendorFromRow(current.rows[0]), ...patch };
      const r = await client.query(
        `UPDATE vendors SET name = $2, email = $3, phone = $4, external_source = $5, external_id = $6
         WHERE id = $1 RETURNING *`,
        [id, merged.name, merged.email ?? null, merged.phone ?? null, merged.externalSource ?? null, merged.externalId ?? null]
      );
      return vendorFromRow(r.rows[0]);
    });
  }

  async getVendor(id: string): Promise<Vendor | null> {
    try {
      const r = await this.pool.query('SELECT * FROM vendors WHERE id = $1', [id]);
      return r.rows[0] ? vendorFromRow(r.rows[0]) : null;
    } catch (error) {
      logger.error('Error reading vendor:', error);
      throw new DatabaseError('Failed to read vendor');
    }
  }

  async listVendors(): Promise<Vendor[]> {
    try {
      const r = await this.pool.query('SELECT * FROM vendors ORDER BY name, id');
      return r.rows.map(vendorFromRow);
    } catch (error) {
      logger.error('Error listing vendors:', error);
      throw new DatabaseError('Failed to list vendors');
    }
  }

  // ===== Campaigns (T-70) =====
  // Names are unique per org ignoring case. A campaign's sales are its orders; refunds follow the original order.

  /** `{ id, name }` of a campaign in this org, or the unknown-campaign error. */
  private async campaignTag(q: PgQuery, id: string): Promise<{ id: string; name: string }> {
    const r = await q.query('SELECT id, name FROM campaigns WHERE id = $1', [id]);
    if (!r.rows[0]) throw new ValidationError(UNKNOWN_CAMPAIGN);
    return { id: String(r.rows[0].id), name: String(r.rows[0].name) };
  }

  async createCampaign(input: NewCampaign): Promise<Campaign> {
    return this.inTransaction('create campaign', async (client) => {
      try {
        const r = await client.query(
          `INSERT INTO campaigns (name, starts_on, ends_on, goal_cents, active, external_source, external_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
          [input.name, input.startsOn ?? null, input.endsOn ?? null, input.goalCents ?? null, input.active ?? true,
           input.externalSource ?? null, input.externalId ?? null]
        );
        return campaignFromRow(r.rows[0]);
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new ConflictError('A campaign with that name already exists', CAMPAIGN_NAME_TAKEN);
        throw error;
      }
    });
  }

  async updateCampaign(id: string, patch: Partial<NewCampaign>): Promise<Campaign | null> {
    return this.inTransaction('update campaign', async (client) => {
      const current = await client.query('SELECT * FROM campaigns WHERE id = $1 FOR UPDATE', [id]);
      if (!current.rows[0]) return null;
      const m = { ...campaignFromRow(current.rows[0]), ...patch };
      try {
        const r = await client.query(
          `UPDATE campaigns SET name = $2, starts_on = $3, ends_on = $4, goal_cents = $5, active = $6,
             external_source = $7, external_id = $8 WHERE id = $1 RETURNING *`,
          [id, m.name, m.startsOn ?? null, m.endsOn ?? null, m.goalCents ?? null, m.active, m.externalSource ?? null, m.externalId ?? null]
        );
        return campaignFromRow(r.rows[0]);
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw new ConflictError('A campaign with that name already exists', CAMPAIGN_NAME_TAKEN);
        throw error;
      }
    });
  }

  async getCampaign(id: string): Promise<Campaign | null> {
    try {
      const r = await this.pool.query('SELECT * FROM campaigns WHERE id = $1', [id]);
      return r.rows[0] ? campaignFromRow(r.rows[0]) : null;
    } catch (error) {
      logger.error('Error reading campaign:', error);
      throw new DatabaseError('Failed to read campaign');
    }
  }

  async listCampaigns(): Promise<Campaign[]> {
    try {
      const r = await this.pool.query('SELECT * FROM campaigns ORDER BY active DESC, LOWER(name), id');
      return r.rows.map(campaignFromRow);
    } catch (error) {
      logger.error('Error listing campaigns:', error);
      throw new DatabaseError('Failed to list campaigns');
    }
  }

  /** 'has_sales' when any order carries the campaign: such a campaign can only be deactivated. */
  async deleteCampaign(id: string): Promise<'deleted' | 'not_found' | 'has_sales'> {
    return this.inTransaction('delete campaign', async (client) => {
      const locked = await client.query('SELECT 1 FROM campaigns WHERE id = $1 FOR UPDATE', [id]);
      if (!locked.rows[0]) return 'not_found';
      const used = await client.query('SELECT 1 FROM orders WHERE campaign_id = $1 LIMIT 1', [id]);
      if (used.rows[0]) return 'has_sales';
      await client.query('DELETE FROM campaigns WHERE id = $1', [id]);
      return 'deleted';
    });
  }

  /** Sets the campaign of an order after the sale; returns the old and new tag, or null when there is no such order. */
  async setOrderCampaign(orderId: string, campaignId: string | null): Promise<{ before: string | null; after: string | null } | null> {
    return this.inTransaction('retag order', async (client) => {
      if (campaignId) await this.campaignTag(client, campaignId);
      const r = await client.query(
        `WITH old AS (SELECT id, campaign_id FROM orders WHERE id = $1 FOR UPDATE)
         UPDATE orders o SET campaign_id = $2 FROM old WHERE o.id = old.id RETURNING old.campaign_id AS before`,
        [orderId, campaignId]
      );
      return r.rows[0] ? { before: r.rows[0].before ?? null, after: campaignId } : null;
    });
  }

  /** Per-campaign cents for orders placed in `range` and refunds raised in it; no range means all time. */
  async getCampaignTotals(range: ReportRange | null, campaignId?: string): Promise<CampaignTotals[]> {
    try {
      const where = (col: string, idCol: string, params: unknown[]): string => {
        const parts: string[] = [`${idCol} IS NOT NULL`];
        if (range) {
          params.push(range.from, range.to);
          parts.push(`${col} >= to_timestamp($${params.length - 1} / 1000.0)`, `${col} <= to_timestamp($${params.length} / 1000.0)`);
        }
        if (campaignId) {
          params.push(campaignId);
          parts.push(`${idCol} = $${params.length}::uuid`);
        }
        return parts.join(' AND ');
      };
      const orderParams: unknown[] = [];
      const orders = await this.pool.query(
        `SELECT campaign_id, COUNT(*) AS order_count,
                COALESCE(SUM(subtotal_cents - gift_card_sold_cents - donation_cents), 0) AS gross,
                COALESCE(SUM(total_cents - tip_cents - gift_card_sold_cents - donation_cents), 0) AS net,
                COALESCE(SUM(donation_cents), 0) AS donations
           FROM orders WHERE ${where('created_at', 'campaign_id', orderParams)} GROUP BY campaign_id`,
        orderParams
      );
      const refundParams: unknown[] = [];
      const refunds = await this.pool.query(
        `SELECT o.campaign_id, COALESCE(SUM(r.total_cents), 0) AS refunded,
                COALESCE(SUM((SELECT COALESCE(SUM(ri.line_total_cents), 0) FROM return_items ri
                               WHERE ri.return_id = r.id AND ri.product_id = '${DONATION_LINE_ID}')), 0) AS donation_refunded
           FROM returns r JOIN orders o ON o.id = r.original_order_id
          WHERE r.status = 'completed' AND ${where('r.created_at', 'o.campaign_id', refundParams)} GROUP BY o.campaign_id`,
        refundParams
      );
      return totalsFromRows(orders.rows, refunds.rows);
    } catch (error) {
      logger.error('Error getting campaign totals:', error);
      throw new DatabaseError('Failed to get campaign totals');
    }
  }

  async createPurchaseOrder(input: NewPurchaseOrder): Promise<PurchaseOrderDetail> {
    return this.inTransaction('create purchase order', async (client) => {
      await requireVendor(client, input.vendorId);
      const counter = await client.query(
        `INSERT INTO po_counters (org_id, next_number) VALUES ($1, 2)
         ON CONFLICT (org_id) DO UPDATE SET next_number = po_counters.next_number + 1
         RETURNING next_number - 1 AS number`,
        [currentOrgId()]
      );
      const created = await client.query(
        `INSERT INTO purchase_orders (org_id, number, vendor_id, expected_at, notes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [currentOrgId(), counter.rows[0].number, input.vendorId, input.expectedAt, input.notes, input.actorId]
      );
      await insertPoLines(client, created.rows[0].id, input.lines);
      return readPoDetail(client, (await readPo(client, created.rows[0].id)) as PurchaseOrder);
    });
  }

  async getLastPoVendors(variantIds: string[]): Promise<LastPoVendor[]> {
    try {
      if (variantIds.length === 0) return [];
      const result = await this.pool.query(
        `SELECT l.variant_id, p.vendor_id, v.name AS vendor_name, l.unit_cost_cents
         FROM purchase_order_lines l
         JOIN purchase_orders p ON p.id = l.po_id JOIN vendors v ON v.id = p.vendor_id
         WHERE p.status <> 'cancelled' AND l.variant_id = ANY($1::uuid[])
         ORDER BY p.number DESC`,
        [variantIds]
      );
      return lastVendorsFromRows(result.rows);
    } catch (error) {
      logger.error('Error reading last purchase order vendors:', error);
      throw new DatabaseError('Failed to read last vendors');
    }
  }

  async getPurchaseOrder(id: string): Promise<PurchaseOrderDetail | null> {
    try {
      const po = await readPo(this.pool, id);
      return po ? await readPoDetail(this.pool, po) : null;
    } catch (error) {
      logger.error('Error reading purchase order:', error);
      throw new DatabaseError('Failed to read purchase order');
    }
  }

  async listPurchaseOrders(
    filter: PurchaseOrderFilter,
    limit: number,
    offset: number
  ): Promise<{ purchaseOrders: PurchaseOrder[]; total: number }> {
    try {
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.status) where.push(`p.status = $${params.push(filter.status)}`);
      if (filter.vendorId) where.push(`p.vendor_id = $${params.push(filter.vendorId)}`);
      const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
      const rows = await this.pool.query(
        `${PO_SELECT}${clause} ORDER BY p.number DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      );
      const total = await this.pool.query(`SELECT COUNT(*) AS n FROM purchase_orders p${clause}`, params);
      return { purchaseOrders: rows.rows.map(purchaseOrderFromRow), total: Number(total.rows[0].n) };
    } catch (error) {
      logger.error('Error listing purchase orders:', error);
      throw new DatabaseError('Failed to list purchase orders');
    }
  }

  async updatePurchaseOrder(id: string, patch: PurchaseOrderPatch): Promise<PurchaseOrderDetail> {
    return this.inTransaction('update purchase order', async (client) => {
      const before = await readPo(client, id, true);
      if (!before) throw new NotFoundError('Purchase order');
      assertEditable(before);
      if (patch.vendorId !== undefined) await requireVendor(client, patch.vendorId);
      await client.query(
        'UPDATE purchase_orders SET vendor_id = $2, expected_at = $3, notes = $4 WHERE id = $1',
        [
          id,
          patch.vendorId ?? before.vendorId,
          patch.expectedAt === undefined ? before.expectedAt : patch.expectedAt,
          patch.notes === undefined ? before.notes : patch.notes,
        ]
      );
      if (patch.lines) {
        await client.query('DELETE FROM purchase_order_lines WHERE po_id = $1', [id]);
        await insertPoLines(client, id, patch.lines);
      }
      return readPoDetail(client, (await readPo(client, id)) as PurchaseOrder);
    });
  }

  /** Send, cancel or close. Only sending emits an event (`purchase_order.sent`). */
  async transitionPurchaseOrder(id: string, action: PoAction): Promise<PurchaseOrderDetail> {
    return this.inTransaction('change purchase order status', async (client) => {
      const before = await readPo(client, id, true);
      if (!before) throw new NotFoundError('Purchase order');
      assertAction(before, action);
      await client.query('UPDATE purchase_orders SET status = $2 WHERE id = $1', [id, action]);
      const po = await readPoDetail(client, (await readPo(client, id)) as PurchaseOrder);
      if (action === 'sent') await insertOutboxEvent(client, 'purchase_order.sent', purchaseOrderEventPayload(po));
      return po;
    });
  }

  /** Adds stock and records the cost for each line, then moves the status; all or nothing. */
  async receivePurchaseOrder(id: string, requested: ReceiveLine[]): Promise<ReceivedPurchaseOrder> {
    return this.inTransaction('receive purchase order', async (client) => {
      const before = await readPo(client, id, true);
      if (!before) throw new NotFoundError('Purchase order');
      const current = await readPoDetail(client, before);
      const plan = planReceive(before, current.lines, requested);
      for (const { line, qty, unitCostCents } of plan.items) {
        const moved = await client.query(
          `UPDATE purchase_order_lines SET qty_received = qty_received + $2
           WHERE id = $1 AND qty_received + $2 <= qty_ordered`,
          [line.id, qty]
        );
        const stocked = await client.query(
          'UPDATE product_variants SET stock = stock + $2, unit_cost_cents = $3 WHERE id = $1',
          [line.variantId, qty, unitCostCents]
        );
        if (moved.rowCount === 0) throw new ConflictError('Cannot receive more than was ordered', 'PO_OVER_RECEIVE');
        if (stocked.rowCount === 0) throw new ValidationError('A received product no longer exists');
      }
      await client.query('UPDATE purchase_orders SET status = $2 WHERE id = $1', [id, plan.status]);
      const po = await readPoDetail(client, (await readPo(client, id)) as PurchaseOrder);
      const receivedInFull = plan.status === 'received';
      if (receivedInFull) await insertOutboxEvent(client, 'purchase_order.received', purchaseOrderEventPayload(po));
      return { purchaseOrder: po, receivedInFull };
    });
  }

  // ===== Service Operations =====
  async getAllServices(): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM services ORDER BY name ASC'
      );

      return result.rows.map((s) => ({
        id: s.id,
        name: s.name,
        category: s.category,
        description: s.description,
        basePrice: centsToDollarsOrNull(s.base_price_cents),
        unitType: s.unit_type,
        isActive: s.is_active,
        createdAt: new Date(s.created_at).getTime(),
        updatedAt: new Date(s.updated_at).getTime(),
      }));
    } catch (error) {
      logger.error('Error getting all services:', error);
      throw new DatabaseError('Failed to get services');
    }
  }

  async getServiceById(id: string): Promise<any | null> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM services WHERE id = $1',
        [id]
      );

      if (result.rows.length === 0) {
        return null;
      }

      const s = result.rows[0];
      return {
        id: s.id,
        name: s.name,
        category: s.category,
        description: s.description,
        basePrice: centsToDollarsOrNull(s.base_price_cents),
        unitType: s.unit_type,
        isActive: s.is_active,
        createdAt: new Date(s.created_at).getTime(),
        updatedAt: new Date(s.updated_at).getTime(),
      };
    } catch (error) {
      logger.error('Error getting service by ID:', error);
      throw new DatabaseError('Failed to get service');
    }
  }

  async createService(service: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const result = await this.pool.query(
        `INSERT INTO services (name, category, description, base_price_cents, unit_type, is_active)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [
          service.name,
          service.category,
          service.description,
          toCentsOrNull(service.basePrice),
          service.unitType || 'flat',
          service.isActive !== false,
        ]
      );

      const s = result.rows[0];
      return {
        id: s.id,
        name: s.name,
        category: s.category,
        description: s.description,
        basePrice: centsToDollarsOrNull(s.base_price_cents),
        unitType: s.unit_type,
        isActive: s.is_active,
        createdAt: new Date(s.created_at).getTime(),
        updatedAt: new Date(s.updated_at).getTime(),
      };
    } catch (error) {
      logger.error('Error creating service:', error);
      throw new DatabaseError('Failed to create service');
    }
  }

  async updateService(id: string, service: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    try {
      const result = await this.pool.query(
        `UPDATE services 
         SET name = COALESCE($1, name),
             category = COALESCE($2, category),
             description = COALESCE($3, description),
             base_price_cents = COALESCE($4, base_price_cents),
             unit_type = COALESCE($5, unit_type),
             is_active = COALESCE($6, is_active),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $7
         RETURNING *`,
        [
          service.name,
          service.category,
          service.description,
          toCentsOrNull(service.basePrice),
          service.unitType,
          service.isActive,
          id,
        ]
      );

      if (result.rows.length === 0) {
        return null;
      }

      const s = result.rows[0];
      return {
        id: s.id,
        name: s.name,
        category: s.category,
        description: s.description,
        basePrice: centsToDollarsOrNull(s.base_price_cents),
        unitType: s.unit_type,
        isActive: s.is_active,
        createdAt: new Date(s.created_at).getTime(),
        updatedAt: new Date(s.updated_at).getTime(),
      };
    } catch (error) {
      logger.error('Error updating service:', error);
      throw new DatabaseError('Failed to update service');
    }
  }

  async deleteService(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        'DELETE FROM services WHERE id = $1 RETURNING id',
        [id]
      );
      return result.rows.length > 0;
    } catch (error) {
      logger.error('Error deleting service:', error);
      throw new DatabaseError('Failed to delete service');
    }
  }

  // ===== User Operations =====
  async getAllUsers(): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT u.*, 
                COALESCE(array_agg(r.id) FILTER (WHERE r.id IS NOT NULL), ARRAY[]::uuid[]) as role_ids,
                COALESCE(json_agg(json_build_object(
                  'id', r.id,
                  'name', r.name,
                  'systemRole', r.system_role,
                  'permissions', r.permissions
                )) FILTER (WHERE r.id IS NOT NULL), '[]'::json) as roles
         FROM users u
         LEFT JOIN user_roles ur ON u.id = ur.user_id
         LEFT JOIN roles r ON ur.role_id = r.id
         GROUP BY u.id
         ORDER BY u.name ASC`
      );

      // Hand-picked, never `...u`: the row carries `pin_hash`, and a spread
      // here would put every cashier's PIN hash on the wire the moment a route
      // returned this list. The PIN fields that ARE here say only whether a PIN
      // exists and whether it is currently locked out, which is what the admin
      // screen needs to offer an unlock.
      return result.rows.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        status: u.status,
        identityId: u.identity_id ?? null,
        roleIds: u.role_ids || [],
        roles: u.roles || [],
        pinSetAt: u.pin_set_at ? new Date(u.pin_set_at).getTime() : null,
        pinLockedUntil: u.pin_locked_until ? new Date(u.pin_locked_until).getTime() : null,
        canOverride: Boolean(u.can_override),
        // The password lockout's counterpart to pinLockedUntil, so the admin
        // screen can offer the unlock for one exactly as it does for the other.
        passwordLockedUntil: u.password_locked_until
          ? new Date(u.password_locked_until).getTime()
          : null,
        lastLoginAt: u.last_login_at ? new Date(u.last_login_at).getTime() : null,
        createdAt: new Date(u.created_at).getTime(),
      }));
    } catch (error) {
      logger.error('Error getting all users:', error);
      throw new DatabaseError('Failed to get users');
    }
  }

  async createUser(user: Record<string, unknown>): Promise<Record<string, unknown>> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const result = await client.query(
        `INSERT INTO users (email, password_hash, name, status)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [user.email, user.passwordHash, user.name, user.status || 'active']
      );

      const newUser = result.rows[0];

      // Assign roles if provided
      if (Array.isArray(user.roleIds) && user.roleIds.length > 0) {
        for (const roleId of asRows(user.roleIds)) {
          await client.query(
            'INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)',
            [newUser.id, roleId]
          );
        }
      }

      await client.query('COMMIT');

      return {
        id: newUser.id,
        email: newUser.email,
        name: newUser.name,
        status: newUser.status,
        roleIds: user.roleIds || [],
        createdAt: new Date(newUser.created_at).getTime(),
      };
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error creating user:', error);
      throw new DatabaseError('Failed to create user');
    } finally {
      client.release();
    }
  }

  async updateUser(id: string, user: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const updates: string[] = [];
      const values: unknown[] = [];
      let paramIndex = 1;

      if (user.name !== undefined) {
        updates.push(`name = $${paramIndex++}`);
        values.push(user.name);
      }
      if (user.email !== undefined) {
        updates.push(`email = $${paramIndex++}`);
        values.push(user.email);
      }
      if (user.passwordHash !== undefined) {
        updates.push(`password_hash = $${paramIndex++}`);
        values.push(user.passwordHash);
        // A new password is a chosen one: it ends a provisioned account's forced change.
        updates.push('must_change_password = false');
      }
      if (user.status !== undefined) {
        updates.push(`status = $${paramIndex++}`);
        values.push(user.status);
      }
      // Whether this person may approve a manager override. Without a way to
      // set it, `can_override` would be false for everybody and the override
      // flow would be unreachable in production.
      if (user.canOverride !== undefined) {
        updates.push(`can_override = $${paramIndex++}`);
        values.push(Boolean(user.canOverride));
      }

      values.push(id);

      // A roleIds-only patch has no columns to set; just load the row.
      const result = updates.length > 0
        ? await client.query(
            `UPDATE users SET ${updates.join(', ')} WHERE id = $${paramIndex} RETURNING *`,
            values
          )
        : await client.query('SELECT * FROM users WHERE id = $1', [id]);

      if (result.rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }

      // Update roles if provided
      if (user.roleIds !== undefined) {
        await client.query('DELETE FROM user_roles WHERE user_id = $1', [id]);
        for (const roleId of asRows(user.roleIds)) {
          await client.query(
            'INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)',
            [id, roleId]
          );
        }
      }

      await client.query('COMMIT');

      const updatedUser = result.rows[0];
      return {
        id: updatedUser.id,
        email: updatedUser.email,
        name: updatedUser.name,
        status: updatedUser.status,
        roleIds: user.roleIds || [],
        createdAt: new Date(updatedUser.created_at).getTime(),
      };
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error updating user:', error);
      throw new DatabaseError('Failed to update user');
    } finally {
      client.release();
    }
  }

  async deleteUser(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        'DELETE FROM users WHERE id = $1 RETURNING id',
        [id]
      );
      return result.rows.length > 0;
    } catch (error) {
      logger.error('Error deleting user:', error);
      throw new DatabaseError('Failed to delete user');
    }
  }

  // ===== Role Operations =====
  async getAllRoles(): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM roles ORDER BY name ASC'
      );

      return result.rows.map((r) => ({
        id: r.id,
        name: r.name,
        systemRole: r.system_role,
        permissions: typeof r.permissions === 'string' 
          ? JSON.parse(r.permissions) 
          : r.permissions,
      }));
    } catch (error) {
      logger.error('Error getting all roles:', error);
      throw new DatabaseError('Failed to get roles');
    }
  }

  async getRoleById(id: string): Promise<any | null> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM roles WHERE id = $1',
        [id]
      );

      if (result.rows.length === 0) {
        return null;
      }

      const r = result.rows[0];
      return {
        id: r.id,
        name: r.name,
        systemRole: r.system_role,
        permissions: typeof r.permissions === 'string' 
          ? JSON.parse(r.permissions) 
          : r.permissions,
      };
    } catch (error) {
      logger.error('Error getting role by ID:', error);
      throw new DatabaseError('Failed to get role');
    }
  }

  async createRole(role: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const result = await this.pool.query(
        `INSERT INTO roles (name, system_role, permissions)
         VALUES ($1, $2, $3)
         RETURNING *`,
        [role.name, role.systemRole, JSON.stringify(role.permissions)]
      );

      const r = result.rows[0];
      return {
        id: r.id,
        name: r.name,
        systemRole: r.system_role,
        permissions: typeof r.permissions === 'string' 
          ? JSON.parse(r.permissions) 
          : r.permissions,
      };
    } catch (error) {
      logger.error('Error creating role:', error);
      throw new DatabaseError('Failed to create role');
    }
  }

  async updateRole(id: string, role: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    try {
      const result = await this.pool.query(
        `UPDATE roles 
         SET name = COALESCE($1, name),
             system_role = COALESCE($2, system_role),
             permissions = COALESCE($3, permissions)
         WHERE id = $4
         RETURNING *`,
        [role.name, role.systemRole, role.permissions ? JSON.stringify(role.permissions) : null, id]
      );

      if (result.rows.length === 0) {
        return null;
      }

      const r = result.rows[0];
      return {
        id: r.id,
        name: r.name,
        systemRole: r.system_role,
        permissions: typeof r.permissions === 'string' 
          ? JSON.parse(r.permissions) 
          : r.permissions,
      };
    } catch (error) {
      logger.error('Error updating role:', error);
      throw new DatabaseError('Failed to update role');
    }
  }

  async deleteRole(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        'DELETE FROM roles WHERE id = $1 RETURNING id',
        [id]
      );
      return result.rows.length > 0;
    } catch (error) {
      logger.error('Error deleting role:', error);
      throw new DatabaseError('Failed to delete role');
    }
  }

  // ===== Settings Operations =====
  async getSettings(): Promise<any | null> {
    try {
      const result = await this.pool.query("SELECT * FROM settings WHERE org_id = current_setting('app.org_id')::uuid");

      if (result.rows.length === 0) {
        return null;
      }

      const s = result.rows[0];
      return {
        taxRateDefault: s.tax_rate_default ? parseFloat(s.tax_rate_default) : 0,
        taxMode: s.tax_mode,
        taxRounding: s.tax_rounding,
        taxDefaultTaxable: s.tax_default_taxable !== false,
        storeName: s.store_name,
        storeEmail: s.store_email,
        storePhone: s.store_phone,
        timezone: s.timezone,
        logoUrl: s.logo_url,
        iconUrl: s.icon_url,
        brandColor: s.brand_color,
        config: s.config || {},
        // Receipt branding
        storeAddress: s.store_address,
        storeCity: s.store_city,
        storeState: s.store_state,
        storeZip: s.store_zip,
        storeNumber: s.store_number,
        receiptLogoUrl: s.receipt_logo_url,
        receiptHeaderText: s.receipt_header_text,
        receiptFooterText: s.receipt_footer_text,
        receiptShowLogo: s.receipt_show_logo !== false,
        receiptShowBarcode: s.receipt_show_barcode !== false,
        features: s.features || {},
        providers: s.providers || {},
      };
    } catch (error) {
      logger.error('Error getting settings:', error);
      throw new DatabaseError('Failed to get settings');
    }
  }

  async updateSettings(settings: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      // Build dynamic update query for all fields
      const result = await this.pool.query(
        `INSERT INTO settings (
          tax_rate_default, store_name, store_email, store_phone, timezone, 
          logo_url, icon_url, brand_color, config,
          store_address, store_city, store_state, store_zip, store_number,
          receipt_logo_url, receipt_header_text, receipt_footer_text, receipt_show_logo, receipt_show_barcode,
          features, providers
        )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19,
           COALESCE($20::jsonb, '{}'::jsonb), COALESCE($21::jsonb, '{}'::jsonb))
         ON CONFLICT (org_id) DO UPDATE SET
           tax_rate_default = COALESCE($1, settings.tax_rate_default),
           store_name = COALESCE($2, settings.store_name),
           store_email = COALESCE($3, settings.store_email),
           store_phone = COALESCE($4, settings.store_phone),
           timezone = COALESCE($5, settings.timezone),
           logo_url = COALESCE($6, settings.logo_url),
           icon_url = COALESCE($7, settings.icon_url),
           brand_color = COALESCE($8, settings.brand_color),
           config = COALESCE($9, settings.config),
           store_address = COALESCE($10, settings.store_address),
           store_city = COALESCE($11, settings.store_city),
           store_state = COALESCE($12, settings.store_state),
           store_zip = COALESCE($13, settings.store_zip),
           store_number = COALESCE($14, settings.store_number),
           receipt_logo_url = COALESCE($15, settings.receipt_logo_url),
           receipt_header_text = COALESCE($16, settings.receipt_header_text),
           receipt_footer_text = COALESCE($17, settings.receipt_footer_text),
           receipt_show_logo = COALESCE($18, settings.receipt_show_logo),
           receipt_show_barcode = COALESCE($19, settings.receipt_show_barcode),
           features = COALESCE($20::jsonb, settings.features),
           providers = COALESCE($21::jsonb, settings.providers)
         RETURNING *`,
        [
          settings.taxRateDefault,
          settings.storeName,
          settings.storeEmail,
          settings.storePhone,
          settings.timezone,
          settings.logoUrl,
          settings.iconUrl,
          settings.brandColor,
          settings.config ? JSON.stringify(settings.config) : null,
          settings.storeAddress,
          settings.storeCity,
          settings.storeState,
          settings.storeZip,
          settings.storeNumber,
          settings.receiptLogoUrl,
          settings.receiptHeaderText,
          settings.receiptFooterText,
          settings.receiptShowLogo,
          settings.receiptShowBarcode,
          settings.features ? JSON.stringify(settings.features) : null,
          settings.providers ? JSON.stringify(settings.providers) : null,
        ]
      );

      const s = result.rows[0];
      return {
        taxRateDefault: s.tax_rate_default ? parseFloat(s.tax_rate_default) : 0,
        storeName: s.store_name,
        storeEmail: s.store_email,
        storePhone: s.store_phone,
        timezone: s.timezone,
        logoUrl: s.logo_url,
        iconUrl: s.icon_url,
        brandColor: s.brand_color,
        config: s.config || {},
        storeAddress: s.store_address,
        storeCity: s.store_city,
        storeState: s.store_state,
        storeZip: s.store_zip,
        storeNumber: s.store_number,
        receiptLogoUrl: s.receipt_logo_url,
        receiptHeaderText: s.receipt_header_text,
        receiptFooterText: s.receipt_footer_text,
        receiptShowLogo: s.receipt_show_logo !== false,
        receiptShowBarcode: s.receipt_show_barcode !== false,
        features: s.features || {},
        providers: s.providers || {},
      };
    } catch (error) {
      logger.error('Error updating settings:', error);
      throw new DatabaseError('Failed to update settings');
    }
  }

  // ===== Audit Log Operations =====
  async createAuditLog(log: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const result = await this.pool.query(
        `INSERT INTO audit_logs (user_id, actor_label, action, entity, entity_id, before, after)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          log.userId ?? null,
          log.actorLabel ?? null,
          log.action,
          log.entity,
          log.entityId,
          log.before ? JSON.stringify(log.before) : null,
          log.after ? JSON.stringify(log.after) : null,
        ]
      );

      const l = result.rows[0];
      return {
        id: l.id,
        timestamp: new Date(l.timestamp).getTime(),
        userId: l.user_id,
        actorLabel: l.actor_label,
        action: l.action,
        entity: l.entity,
        entityId: l.entity_id,
        before: l.before,
        after: l.after,
      };
    } catch (error) {
      logger.error('Error creating audit log:', error);
      throw new DatabaseError('Failed to create audit log');
    }
  }

  /**
   * A page of the audit trail, with the total it was drawn from.
   *
   * The count is what makes this paginable: without it a caller cannot tell a
   * short last page from the end of the log, and the screen above this was
   * loading the newest hundred rows and filtering them in the browser — a
   * search box that looked like it searched the audit log and searched one page
   * of it.
   *
   * Filters are applied in SQL for the same reason. `WHERE` is assembled from a
   * list of conditions rather than by appending, so adding one cannot depend on
   * whether it happens to be first.
   */
  async getAuditLogs(options?: AuditLogQuery): Promise<{ logs: DbRow[]; total: number }> {
    try {
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (options?.userId) {
        params.push(options.userId);
        conditions.push(`al.user_id = $${params.length}`);
      }
      if (options?.entity) {
        params.push(options.entity);
        conditions.push(`al.entity = $${params.length}`);
      }
      if (options?.action) {
        params.push(options.action);
        conditions.push(`al.action = $${params.length}`);
      }
      if (options?.from !== undefined) {
        params.push(options.from);
        conditions.push(`al.timestamp >= to_timestamp($${params.length} / 1000.0)`);
      }
      if (options?.to !== undefined) {
        params.push(options.to);
        conditions.push(`al.timestamp <= to_timestamp($${params.length} / 1000.0)`);
      }

      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const countResult = await this.pool.query(
        `SELECT COUNT(*) as total FROM audit_logs al ${where}`,
        params
      );

      const limit = options?.limit ?? 50;
      const offset = options?.offset ?? 0;

      const result = await this.pool.query(
        `SELECT al.*, u.name as user_name, u.email as user_email
         FROM audit_logs al
         LEFT JOIN users u ON al.user_id = u.id
         ${where}
         ORDER BY al.timestamp DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      );

      return {
        logs: result.rows.map((l) => ({
          id: l.id,
          timestamp: new Date(l.timestamp).getTime(),
          userId: l.user_id,
          userName: l.user_name,
          userEmail: l.user_email,
          actorLabel: l.actor_label,
          action: l.action,
          entity: l.entity,
          entityId: l.entity_id,
          before: l.before,
          after: l.after,
        })),
        total: parseInt(countResult.rows[0].total, 10),
      };
    } catch (error) {
      logger.error('Error getting audit logs:', error);
      throw new DatabaseError('Failed to get audit logs');
    }
  }

  // ===== Quote Operations =====
  async getAllQuotes(): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT q.*, c.name as customer_name, c.email as customer_email
         FROM quotes q
         LEFT JOIN customers c ON q.customer_id = c.id
         ORDER BY q.created_at DESC`
      );

      // Get all quote items
      const quoteIds = result.rows.map(q => q.id);
      const itemsMap = new Map<string, unknown[]>();

      if (quoteIds.length > 0) {
        const itemsResult = await this.pool.query(
          `SELECT qi.*, s.name as service_name
           FROM quote_items qi
           LEFT JOIN services s ON qi.service_id = s.id
           WHERE qi.quote_id = ANY($1::uuid[])`,
          [quoteIds]
        );

        itemsResult.rows.forEach((item) => {
          const quoteId = item.quote_id;
          if (!itemsMap.has(quoteId)) {
            itemsMap.set(quoteId, []);
          }
          itemsMap.get(quoteId)!.push(quoteItemFromRow(item));
        });
      }

      return result.rows.map((q) => ({
        id: q.id,
        customerId: q.customer_id,
        customerName: q.customer_name,
        customerEmail: q.customer_email,
        status: q.status,
        subtotal: centsToDollars(q.subtotal_cents),
        taxTotal: centsToDollars(q.tax_total_cents),
        total: centsToDollars(q.total_cents),
        notes: q.notes,
        createdAt: new Date(q.created_at).getTime(),
        expiresAt: q.expires_at ? new Date(q.expires_at).getTime() : null,
        items: itemsMap.get(q.id) || [],
      }));
    } catch (error) {
      logger.error('Error getting all quotes:', error);
      throw new DatabaseError('Failed to get quotes');
    }
  }

  async getQuoteById(id: string): Promise<any | null> {
    try {
      const quoteResult = await this.pool.query(
        `SELECT q.*, c.name as customer_name, c.email as customer_email
         FROM quotes q
         LEFT JOIN customers c ON q.customer_id = c.id
         WHERE q.id = $1`,
        [id]
      );

      if (quoteResult.rows.length === 0) {
        return null;
      }

      const q = quoteResult.rows[0];

      const itemsResult = await this.pool.query(
        `SELECT qi.*, s.name as service_name
         FROM quote_items qi
         LEFT JOIN services s ON qi.service_id = s.id
         WHERE qi.quote_id = $1`,
        [id]
      );

      return {
        id: q.id,
        customerId: q.customer_id,
        customerName: q.customer_name,
        customerEmail: q.customer_email,
        status: q.status,
        subtotal: centsToDollars(q.subtotal_cents),
        taxTotal: centsToDollars(q.tax_total_cents),
        total: centsToDollars(q.total_cents),
        notes: q.notes,
        createdAt: new Date(q.created_at).getTime(),
        expiresAt: q.expires_at ? new Date(q.expires_at).getTime() : null,
        items: itemsResult.rows.map(quoteItemFromRow),
      };
    } catch (error) {
      logger.error('Error getting quote by ID:', error);
      throw new DatabaseError('Failed to get quote');
    }
  }

  async getQuotesByCustomer(customerId: string): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT q.*, c.name as customer_name, c.email as customer_email
         FROM quotes q
         LEFT JOIN customers c ON q.customer_id = c.id
         WHERE q.customer_id = $1
         ORDER BY q.created_at DESC`,
        [customerId]
      );

      // Get items for these quotes
      const quoteIds = result.rows.map(q => q.id);
      const itemsMap = new Map<string, unknown[]>();

      if (quoteIds.length > 0) {
        const itemsResult = await this.pool.query(
          `SELECT qi.*, s.name as service_name
           FROM quote_items qi
           LEFT JOIN services s ON qi.service_id = s.id
           WHERE qi.quote_id = ANY($1::uuid[])`,
          [quoteIds]
        );

        itemsResult.rows.forEach((item) => {
          const quoteId = item.quote_id;
          if (!itemsMap.has(quoteId)) {
            itemsMap.set(quoteId, []);
          }
          itemsMap.get(quoteId)!.push(quoteItemFromRow(item));
        });
      }

      return result.rows.map((q) => ({
        id: q.id,
        customerId: q.customer_id,
        customerName: q.customer_name,
        customerEmail: q.customer_email,
        status: q.status,
        subtotal: centsToDollars(q.subtotal_cents),
        taxTotal: centsToDollars(q.tax_total_cents),
        total: centsToDollars(q.total_cents),
        notes: q.notes,
        createdAt: new Date(q.created_at).getTime(),
        expiresAt: q.expires_at ? new Date(q.expires_at).getTime() : null,
        items: itemsMap.get(q.id) || [],
      }));
    } catch (error) {
      logger.error('Error getting quotes by customer:', error);
      throw new DatabaseError('Failed to get quotes');
    }
  }

  async createQuote(quote: Record<string, unknown>): Promise<Record<string, unknown>> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const quoteResult = await client.query(
        `INSERT INTO quotes (customer_id, status, subtotal_cents, tax_total_cents, total_cents, notes, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          quote.customerId,
          quote.status || 'draft',
          toCents(Number(quote.subtotal)),
          toCents(Number(quote.taxTotal || 0)),
          toCents(Number(quote.total)),
          quote.notes,
          quote.expiresAt ? new Date(quote.expiresAt as string) : null,
        ]
      );

      const newQuote = quoteResult.rows[0];
      const items = [];

      if (Array.isArray(quote.items) && quote.items.length > 0) {
        for (const item of asRows(quote.items)) {
          const itemResult = await client.query(
            `INSERT INTO quote_items (quote_id, service_id, description, quantity, unit_price_cents, line_total_cents, product_id, variant_id, modifier_option_ids, notes)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING *`,
            [
              newQuote.id,
              item.serviceId,
              item.description,
              item.quantity,
              toCents(Number(item.unitPrice)),
              toCents(Number(item.lineTotal)),
              ...quoteItemProductColumns(item),
            ]
          );
          items.push(quoteItemFromRow(itemResult.rows[0]));
        }
      }

      await client.query('COMMIT');

      return {
        id: newQuote.id,
        customerId: newQuote.customer_id,
        status: newQuote.status,
        subtotal: centsToDollars(newQuote.subtotal_cents),
        taxTotal: centsToDollars(newQuote.tax_total_cents),
        total: centsToDollars(newQuote.total_cents),
        notes: newQuote.notes,
        createdAt: new Date(newQuote.created_at).getTime(),
        expiresAt: newQuote.expires_at ? new Date(newQuote.expires_at).getTime() : null,
        items,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error creating quote:', error);
      throw new DatabaseError('Failed to create quote');
    } finally {
      client.release();
    }
  }

  async updateQuote(id: string, quote: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const result = await client.query(
        `UPDATE quotes SET
           customer_id = COALESCE($1, customer_id),
           status = COALESCE($2, status),
           subtotal_cents = COALESCE($3, subtotal_cents),
           tax_total_cents = COALESCE($4, tax_total_cents),
           total_cents = COALESCE($5, total_cents),
           notes = COALESCE($6, notes),
           expires_at = COALESCE($7, expires_at)
         WHERE id = $8
         RETURNING *`,
        [
          quote.customerId,
          quote.status,
          toCentsOrNull(quote.subtotal),
          toCentsOrNull(quote.taxTotal),
          toCentsOrNull(quote.total),
          quote.notes,
          quote.expiresAt ? new Date(quote.expiresAt as string) : null,
          id,
        ]
      );

      if (result.rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }

      // Update items if provided
      if (quote.items) {
        await client.query('DELETE FROM quote_items WHERE quote_id = $1', [id]);
        for (const item of asRows(quote.items)) {
          await client.query(
            `INSERT INTO quote_items (quote_id, service_id, description, quantity, unit_price_cents, line_total_cents, product_id, variant_id, modifier_option_ids, notes)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [id, item.serviceId, item.description, item.quantity, toCents(Number(item.unitPrice)), toCents(Number(item.lineTotal)), ...quoteItemProductColumns(item)]
          );
        }
      }

      await client.query('COMMIT');

      return this.getQuoteById(id);
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error updating quote:', error);
      throw new DatabaseError('Failed to update quote');
    } finally {
      client.release();
    }
  }

  async updateQuoteStatus(id: string, status: string): Promise<any | null> {
    try {
      const result = await this.pool.query(
        `UPDATE quotes SET status = $1 WHERE id = $2 RETURNING *`,
        [status, id]
      );

      if (result.rows.length === 0) {
        return null;
      }

      return this.getQuoteById(id);
    } catch (error) {
      logger.error('Error updating quote status:', error);
      throw new DatabaseError('Failed to update quote status');
    }
  }

  async deleteQuote(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        'DELETE FROM quotes WHERE id = $1 RETURNING id',
        [id]
      );
      return result.rows.length > 0;
    } catch (error) {
      logger.error('Error deleting quote:', error);
      throw new DatabaseError('Failed to delete quote');
    }
  }

  // ===== Order Operations Extended =====
  async getOrdersByCustomerEmail(email: string): Promise<DbRow[]> {
    return this.getOrdersByCustomerField('customer_email', email);
  }

  /** Exact match on the phone stored with the sale (the POS copies it from the customer record). */
  async getOrdersByCustomerPhone(phone: string): Promise<DbRow[]> {
    return this.getOrdersByCustomerField('customer_phone', phone);
  }

  private async getOrdersByCustomerField(
    column: 'customer_email' | 'customer_phone',
    value: string
  ): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT * FROM orders WHERE ${column} = $1 ORDER BY created_at DESC`,
        [value]
      );

      const orderIds = result.rows.map(o => o.id);
      const itemsMap = new Map<string, unknown[]>();

      if (orderIds.length > 0) {
        const itemsResult = await this.pool.query(
          `SELECT * FROM order_items WHERE order_id = ANY($1::uuid[])`,
          [orderIds]
        );

        itemsResult.rows.forEach((item) => {
          const orderId = item.order_id;
          if (!itemsMap.has(orderId)) {
            itemsMap.set(orderId, []);
          }
          itemsMap.get(orderId)!.push(mapOrderItemRow(item));
        });
      }

      return result.rows.map((order) => ({
        ...mapOrderRow(order),
        items: itemsMap.get(order.id) || [],
      }));
    } catch (error) {
      logger.error(`Error getting orders by ${column}:`, error);
      throw new DatabaseError('Failed to get orders');
    }
  }

  // ===== API Key Operations =====
  async getAllApiKeys(): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT ak.*, u.name as created_by_name, u.email as created_by_email
         FROM api_keys ak
         LEFT JOIN users u ON ak.created_by = u.id
         ORDER BY ak.created_at DESC`
      );

      return result.rows.map((k) => ({
        id: k.id,
        name: k.name,
        description: k.description,
        keyPrefix: k.key_prefix,
        keyHash: k.key_hash,
        scopes: k.scopes || ['read'],
        rateLimit: k.rate_limit,
        isActive: k.is_active,
        lastUsedAt: k.last_used_at ? new Date(k.last_used_at).getTime() : null,
        expiresAt: k.expires_at ? new Date(k.expires_at).getTime() : null,
        createdBy: k.created_by,
        createdByName: k.created_by_name,
        createdByEmail: k.created_by_email,
        createdAt: new Date(k.created_at).getTime(),
        updatedAt: new Date(k.updated_at).getTime(),
      }));
    } catch (error) {
      logger.error('Error getting all API keys:', error);
      throw new DatabaseError('Failed to get API keys');
    }
  }

  async getApiKeyById(id: string): Promise<any | null> {
    try {
      const result = await this.pool.query(
        `SELECT ak.*, u.name as created_by_name, u.email as created_by_email
         FROM api_keys ak
         LEFT JOIN users u ON ak.created_by = u.id
         WHERE ak.id = $1`,
        [id]
      );

      if (result.rows.length === 0) {
        return null;
      }

      const k = result.rows[0];
      return {
        id: k.id,
        name: k.name,
        description: k.description,
        keyPrefix: k.key_prefix,
        keyHash: k.key_hash,
        scopes: k.scopes || ['read'],
        rateLimit: k.rate_limit,
        isActive: k.is_active,
        lastUsedAt: k.last_used_at ? new Date(k.last_used_at).getTime() : null,
        expiresAt: k.expires_at ? new Date(k.expires_at).getTime() : null,
        createdBy: k.created_by,
        createdByName: k.created_by_name,
        createdByEmail: k.created_by_email,
        createdAt: new Date(k.created_at).getTime(),
        updatedAt: new Date(k.updated_at).getTime(),
      };
    } catch (error) {
      logger.error('Error getting API key by ID:', error);
      throw new DatabaseError('Failed to get API key');
    }
  }

  async getApiKeyByPrefix(prefix: string): Promise<any | null> {
    try {
      const result = await this.pool.query(
        `SELECT * FROM api_keys WHERE key_prefix = $1 AND is_active = true`,
        [prefix]
      );

      if (result.rows.length === 0) {
        return null;
      }

      return mapApiKeyForAuth(result.rows[0]);
    } catch (error) {
      logger.error('Error getting API key by prefix:', error);
      throw new DatabaseError('Failed to get API key');
    }
  }

  async createApiKey(apiKey: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const result = await this.pool.query(
        `INSERT INTO api_keys (name, description, key_prefix, key_hash, scopes, rate_limit, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [
          apiKey.name,
          apiKey.description,
          apiKey.keyPrefix,
          apiKey.keyHash,
          JSON.stringify(apiKey.scopes || ['read']),
          apiKey.rateLimit || 1000,
          apiKey.expiresAt ? new Date(apiKey.expiresAt as string) : null,
          apiKey.createdBy,
        ]
      );

      const k = result.rows[0];
      return {
        id: k.id,
        name: k.name,
        description: k.description,
        keyPrefix: k.key_prefix,
        scopes: k.scopes || ['read'],
        rateLimit: k.rate_limit,
        isActive: k.is_active,
        expiresAt: k.expires_at ? new Date(k.expires_at).getTime() : null,
        createdBy: k.created_by,
        createdAt: new Date(k.created_at).getTime(),
      };
    } catch (error) {
      logger.error('Error creating API key:', error);
      throw new DatabaseError('Failed to create API key');
    }
  }

  async updateApiKey(id: string, apiKey: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    try {
      const result = await this.pool.query(
        `UPDATE api_keys SET
           name = COALESCE($1, name),
           description = COALESCE($2, description),
           scopes = COALESCE($3, scopes),
           rate_limit = COALESCE($4, rate_limit),
           is_active = COALESCE($5, is_active),
           expires_at = COALESCE($6, expires_at),
           updated_at = NOW()
         WHERE id = $7
         RETURNING *`,
        [
          apiKey.name,
          apiKey.description,
          apiKey.scopes ? JSON.stringify(apiKey.scopes) : null,
          apiKey.rateLimit,
          apiKey.isActive,
          apiKey.expiresAt ? new Date(apiKey.expiresAt as string) : null,
          id,
        ]
      );

      if (result.rows.length === 0) {
        return null;
      }

      return this.getApiKeyById(id);
    } catch (error) {
      logger.error('Error updating API key:', error);
      throw new DatabaseError('Failed to update API key');
    }
  }

  async updateApiKeyLastUsed(id: string): Promise<void> {
    try {
      await this.pool.query(
        `UPDATE api_keys SET last_used_at = NOW() WHERE id = $1`,
        [id]
      );
    } catch (error) {
      logger.error('Error updating API key last used:', error);
    }
  }

  async deleteApiKey(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        'DELETE FROM api_keys WHERE id = $1 RETURNING id',
        [id]
      );
      return result.rows.length > 0;
    } catch (error) {
      logger.error('Error deleting API key:', error);
      throw new DatabaseError('Failed to delete API key');
    }
  }

  // ===== Returns & Refunds Operations =====

  async getAllReturns(filters?: { status?: string; startDate?: number; endDate?: number; customerId?: string }): Promise<DbRow[]> {
    try {
      let query = `
        SELECT r.*, 
               o.total_cents as original_order_total_cents,
               u.name as created_by_name,
               c.name as customer_name
        FROM returns r
        LEFT JOIN orders o ON r.original_order_id = o.id
        LEFT JOIN users u ON r.created_by = u.id
        LEFT JOIN customers c ON r.customer_id = c.id
        WHERE 1=1
      `;
      const params: unknown[] = [];
      let paramIndex = 1;

      if (filters?.status) {
        query += ` AND r.status = $${paramIndex++}`;
        params.push(filters.status);
      }
      if (filters?.startDate) {
        query += ` AND r.created_at >= to_timestamp($${paramIndex++} / 1000.0)`;
        params.push(filters.startDate);
      }
      if (filters?.endDate) {
        query += ` AND r.created_at <= to_timestamp($${paramIndex++} / 1000.0)`;
        params.push(filters.endDate);
      }
      if (filters?.customerId) {
        query += ` AND r.customer_id = $${paramIndex++}`;
        params.push(filters.customerId);
      }

      query += ' ORDER BY r.created_at DESC';

      const result = await this.pool.query(query, params);

      return result.rows.map(r => this.mapReturnRow(r));
    } catch (error) {
      logger.error('Error getting all returns:', error);
      throw new DatabaseError('Failed to get returns');
    }
  }

  async getReturnById(id: string): Promise<any | null> {
    try {
      const returnResult = await this.pool.query(
        `SELECT r.*, 
                o.total_cents as original_order_total_cents,
                u.name as created_by_name,
                a.name as approved_by_name,
                c.name as customer_name
         FROM returns r
         LEFT JOIN orders o ON r.original_order_id = o.id
         LEFT JOIN users u ON r.created_by = u.id
         LEFT JOIN users a ON r.approved_by = a.id
         LEFT JOIN customers c ON r.customer_id = c.id
         WHERE r.id = $1`,
        [id]
      );

      if (returnResult.rows.length === 0) {
        return null;
      }

      // Get return items
      const itemsResult = await this.pool.query(
        'SELECT * FROM return_items WHERE return_id = $1',
        [id]
      );

      const returnData = this.mapReturnRow(returnResult.rows[0]);
      returnData.items = itemsResult.rows.map(item => ({
        id: item.id,
        returnId: item.return_id,
        originalOrderItemId: item.original_order_item_id,
        productId: item.product_id,
        variantId: item.variant_id,
        nameSnapshot: item.name_snapshot,
        size: item.size,
        color: item.color,
        originalQuantity: item.original_quantity,
        returnQuantity: item.return_quantity,
        unitPrice: centsToDollars(item.unit_price_cents),
        lineTotal: centsToDollars(item.line_total_cents),
        condition: item.condition,
        restocked: item.restocked,
        restockedAt: item.restocked_at ? new Date(item.restocked_at).getTime() : null,
        notes: item.notes,
      }));

      return returnData;
    } catch (error) {
      logger.error('Error getting return by ID:', error);
      throw new DatabaseError('Failed to get return');
    }
  }

  async getReturnsByOrder(orderId: string): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT r.*, u.name as created_by_name
         FROM returns r
         LEFT JOIN users u ON r.created_by = u.id
         WHERE r.original_order_id = $1
         ORDER BY r.created_at DESC`,
        [orderId]
      );

      const returns = result.rows.map(r => this.mapReturnRow(r));

      // Items for every return in one query, not one query per return.
      //
      // This is on the path a cashier takes to process a return: the caller uses
      // `originalOrderItemId` to work out how much of each order line has
      // already been refunded, which is what stops the same item being returned
      // twice. `getAllOrders` already batches this way.
      const returnIds = returns.map(r => r.id);
      const itemsByReturn = new Map<string, unknown[]>();

      if (returnIds.length > 0) {
        const itemsResult = await this.pool.query(
          'SELECT * FROM return_items WHERE return_id = ANY($1::uuid[])',
          [returnIds]
        );

        for (const item of itemsResult.rows) {
          const bucket = itemsByReturn.get(item.return_id) ?? [];
          bucket.push({
            id: item.id,
            originalOrderItemId: item.original_order_item_id,
            productId: item.product_id,
            variantId: item.variant_id,
            nameSnapshot: item.name_snapshot,
            returnQuantity: item.return_quantity,
            unitPrice: centsToDollars(item.unit_price_cents),
            lineTotal: centsToDollars(item.line_total_cents),
          });
          itemsByReturn.set(item.return_id, bucket);
        }
      }

      for (const ret of returns) {
        ret.items = itemsByReturn.get(ret.id as string) ?? [];
      }

      return returns;
    } catch (error) {
      logger.error('Error getting returns by order:', error);
      throw new DatabaseError('Failed to get returns');
    }
  }

  /**
   * Returns against many orders at once, without their line items.
   *
   * The receipts list needs only each return's status and total, to work out
   * what a sale actually kept. Calling `getReturnsByOrder` per row cost two
   * queries per order — a hundred round trips to render a page of fifty
   * receipts. Items are deliberately not fetched: nothing on that screen reads
   * them, and they are the expensive half.
   *
   * Each row carries `originalOrderId` so the caller can group them.
   */
  async getReturnSummariesByOrderIds(orderIds: string[]): Promise<DbRow[]> {
    if (orderIds.length === 0) return [];

    try {
      const result = await this.pool.query(
        `SELECT r.*, u.name as created_by_name
         FROM returns r
         LEFT JOIN users u ON r.created_by = u.id
         WHERE r.original_order_id = ANY($1::uuid[])
         ORDER BY r.created_at DESC`,
        [orderIds]
      );

      return result.rows.map(r => this.mapReturnRow(r));
    } catch (error) {
      logger.error('Error getting returns for orders:', error);
      throw new DatabaseError('Failed to get returns');
    }
  }

  async getReturnsByCustomer(customerId: string): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT r.*, o.total_cents as original_order_total_cents
         FROM returns r
         LEFT JOIN orders o ON r.original_order_id = o.id
         WHERE r.customer_id = $1
         ORDER BY r.created_at DESC`,
        [customerId]
      );

      return result.rows.map(r => this.mapReturnRow(r));
    } catch (error) {
      logger.error('Error getting returns by customer:', error);
      throw new DatabaseError('Failed to get returns');
    }
  }

  async createReturn(returnData: Record<string, unknown>): Promise<Record<string, unknown>> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Insert return
      const returnResult = await client.query(
        `INSERT INTO returns (
          original_order_id, return_number, return_type, status,
          customer_email, customer_phone, customer_id,
          subtotal_cents, tax_total_cents, total_cents,
          refund_method, refund_status,
          reason_code, reason_details, internal_notes,
          restock_items, restocking_fee_cents, created_by,
          register_id, cashier_user_id, override_by_user_id, tip_cents
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
        RETURNING *`,
        [
          returnData.originalOrderId,
          returnData.returnNumber,
          returnData.returnType || 'return',
          returnData.status || 'pending',
          returnData.customerEmail,
          returnData.customerPhone,
          returnData.customerId,
          toCents(Number(returnData.subtotal)),
          toCents(Number(returnData.taxTotal || 0)),
          toCents(Number(returnData.total)),
          returnData.refundMethod,
          returnData.refundStatus || 'pending',
          returnData.reasonCode,
          returnData.reasonDetails,
          returnData.internalNotes,
          returnData.restockItems !== false,
          toCents(Number(returnData.restockingFee || 0)),
          returnData.createdBy,
          returnData.registerId ?? null,
          returnData.cashierUserId ?? null,
          returnData.overrideByUserId ?? null,
          toCents(Number(returnData.tip || 0)),
        ]
      );

      const returnId = returnResult.rows[0].id;

      // Negative per-rate rows, so the tax-by-rate report nets the refund against the sale.
      for (const t of (returnData.taxLines as OrderTaxLineInput[] | undefined) ?? []) {
        await client.query(
          `INSERT INTO order_tax_lines (order_id, return_id, rate_id, name, rate_bps, taxable_cents, tax_cents)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [returnData.originalOrderId, returnId, t.rateId, t.name, t.rateBps, t.taxableCents, t.taxCents]
        );
      }

      // Insert return items
      for (const item of asRows(returnData.items)) {
        await client.query(
          `INSERT INTO return_items (
            return_id, original_order_item_id, product_id, variant_id,
            name_snapshot, size, color,
            original_quantity, return_quantity,
            unit_price_cents, line_total_cents, condition, notes
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            returnId,
            item.originalOrderItemId,
            item.productId,
            item.variantId,
            item.nameSnapshot,
            item.size,
            item.color,
            item.originalQuantity,
            item.returnQuantity,
            toCents(Number(item.unitPrice)),
            toCents(Number(item.lineTotal)),
            item.condition || 'good',
            item.notes,
          ]
        );
      }

      await insertOutboxEvent(client, 'order.refunded', {
        id: returnId,
        originalOrderId: returnData.originalOrderId,
        returnNumber: returnData.returnNumber,
        total: returnData.total,
      });

      await client.query('COMMIT');

      return this.getReturnById(returnId);
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error creating return:', error);
      throw new DatabaseError('Failed to create return');
    } finally {
      client.release();
    }
  }

  async updateReturnStatus(id: string, data: { status: string; internalNotes?: string; approvedBy?: string }): Promise<any | null> {
    try {
      const result = await this.pool.query(
        `UPDATE returns SET
          status = $1,
          internal_notes = COALESCE($2, internal_notes),
          approved_by = COALESCE($3, approved_by),
          updated_at = NOW()
        WHERE id = $4
        RETURNING *`,
        [data.status, data.internalNotes, data.approvedBy, id]
      );

      if (result.rows.length === 0) {
        return null;
      }

      return this.getReturnById(id);
    } catch (error) {
      logger.error('Error updating return status:', error);
      throw new DatabaseError('Failed to update return status');
    }
  }

  async updateReturnRefundStatus(id: string, data: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    try {
      const result = await this.pool.query(
        `UPDATE returns SET
          refund_status = COALESCE($1, refund_status),
          refund_method = COALESCE($2, refund_method),
          refund_processed_at = COALESCE(to_timestamp($3 / 1000.0), refund_processed_at),
          store_credit_code = COALESCE($4, store_credit_code),
          store_credit_amount_cents = COALESCE($5, store_credit_amount_cents),
          updated_at = NOW()
        WHERE id = $6
        RETURNING *`,
        [
          data.refundStatus,
          data.refundMethod,
          data.refundProcessedAt,
          data.storeCreditCode,
          toCentsOrNull(data.storeCreditAmount),
          id,
        ]
      );

      if (result.rows.length === 0) {
        return null;
      }

      return this.getReturnById(id);
    } catch (error) {
      logger.error('Error updating return refund status:', error);
      throw new DatabaseError('Failed to update return refund status');
    }
  }

  async getReturnStats(filters?: { startDate?: number; endDate?: number }): Promise<Record<string, unknown>> {
    try {
      let whereClause = '';
      const params: unknown[] = [];

      if (filters?.startDate) {
        whereClause += ' AND created_at >= to_timestamp($1 / 1000.0)';
        params.push(filters.startDate);
      }
      if (filters?.endDate) {
        whereClause += ` AND created_at <= to_timestamp($${params.length + 1} / 1000.0)`;
        params.push(filters.endDate);
      }

      const result = await this.pool.query(
        `SELECT
          COUNT(*) as total_returns,
          COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed_returns,
          COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending_returns,
          COUNT(CASE WHEN status = 'rejected' THEN 1 END) as rejected_returns,
          COALESCE(SUM(CASE WHEN status = 'completed' THEN total_cents ELSE 0 END), 0) as total_refunded_cents,
          COALESCE(SUM(CASE WHEN refund_method = 'store_credit' THEN store_credit_amount_cents ELSE 0 END), 0) as total_store_credits_cents,
          COUNT(DISTINCT customer_id) as unique_customers
        FROM returns
        WHERE 1=1 ${whereClause}`,
        params
      );

      const stats = result.rows[0];
      return {
        totalReturns: parseInt(stats.total_returns),
        completedReturns: parseInt(stats.completed_returns),
        pendingReturns: parseInt(stats.pending_returns),
        rejectedReturns: parseInt(stats.rejected_returns),
        totalRefunded: centsToDollars(stats.total_refunded_cents),
        totalStoreCredits: centsToDollars(stats.total_store_credits_cents),
        uniqueCustomers: parseInt(stats.unique_customers),
      };
    } catch (error) {
      logger.error('Error getting return stats:', error);
      throw new DatabaseError('Failed to get return stats');
    }
  }

  async createRefundTransaction(data: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const status = (data.status as string) || 'completed';
      // Only a real completion time. Stamping this on a pending or failed
      // refund would make the column useless for telling settled money from
      // merely attempted money — which is the question it exists to answer.
      const completedAt = status === 'completed' || status === 'succeeded' ? new Date() : null;
      const result = await this.pool.query(
        `INSERT INTO refund_transactions (
          return_id, order_id, transaction_type, amount_cents, currency,
          payment_method, processor_transaction_id, processor_response,
          status, failure_reason, processed_by, completed_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        RETURNING *`,
        [
          data.returnId,
          data.orderId,
          data.transactionType,
          toCents(Number(data.amount)),
          data.currency || 'USD',
          data.paymentMethod,
          data.processorTransactionId,
          data.processorResponse ?? null,
          status,
          data.failureReason ?? null,
          data.processedBy,
          completedAt,
        ]
      );

      return mapRefundTransactionRow(result.rows[0]);
    } catch (error) {
      logger.error('Error creating refund transaction:', error);
      throw new DatabaseError('Failed to create refund transaction');
    }
  }

  async createStoreCredit(data: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const result = await this.pool.query(
        `INSERT INTO store_credits (
          customer_id, customer_email, return_id, code,
          original_amount_cents, remaining_amount_cents, status, expires_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, to_timestamp($8 / 1000.0))
        RETURNING *`,
        [
          data.customerId,
          data.customerEmail,
          data.returnId,
          data.code,
          toCents(Number(data.originalAmount)),
          toCents(Number(data.remainingAmount)),
          data.status || 'active',
          data.expiresAt,
        ]
      );

      return mapStoreCreditRow(result.rows[0]);
    } catch (error) {
      logger.error('Error creating store credit:', error);
      throw new DatabaseError('Failed to create store credit');
    }
  }

  async getStoreCreditByCode(code: string): Promise<Record<string, unknown> | null> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM store_credits WHERE UPPER(code) = UPPER($1)',
        [code]
      );
      return result.rows[0] ? mapStoreCreditRow(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error getting store credit:', error);
      throw new DatabaseError('Failed to get store credit');
    }
  }

  /**
   * Spend part or all of a store credit.
   *
   * The balance check lives in the `WHERE` clause, not in a read beforehand:
   * two registers presented with the same code would both pass a prior read and
   * both spend it. Here the row lock means only one matches, and the other gets
   * `null` to report as insufficient.
   */
  async redeemStoreCredit(
    code: string,
    amount: number,
    orderId?: string
  ): Promise<Record<string, unknown> | null> {
    try {
      const result = await this.pool.query(
        `UPDATE store_credits
         SET remaining_amount_cents = remaining_amount_cents - $2,
             status = CASE WHEN remaining_amount_cents - $2 <= 0 THEN 'used' ELSE status END,
             used_at = CASE WHEN remaining_amount_cents - $2 <= 0 THEN NOW() ELSE used_at END,
             used_order_id = COALESCE($3, used_order_id)
         WHERE UPPER(code) = UPPER($1)
           AND status = 'active'
           AND remaining_amount_cents >= $2
           AND (expires_at IS NULL OR expires_at > NOW())
         RETURNING *`,
        [code, toCents(amount), orderId ?? null]
      );

      return result.rows[0] ? mapStoreCreditRow(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error redeeming store credit:', error);
      throw new DatabaseError('Failed to redeem store credit');
    }
  }

  async restockReturnItems(returnId: string, itemIds?: string[]): Promise<DbRow[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Get items to restock
      let query = 'SELECT * FROM return_items WHERE return_id = $1 AND restocked = false';
      const params: any[] = [returnId];

      if (itemIds && itemIds.length > 0) {
        query += ' AND id = ANY($2)';
        params.push(itemIds);
      }

      const itemsResult = await client.query(query, params);
      const restockedItems: DbRow[] = [];

      for (const item of itemsResult.rows) {
        // Update stock in product_variants
        if (item.variant_id) {
          await client.query(
            'UPDATE product_variants SET stock = stock + $1 WHERE id = $2',
            [item.return_quantity, item.variant_id]
          );
        }

        // Mark item as restocked
        await client.query(
          'UPDATE return_items SET restocked = true, restocked_at = NOW() WHERE id = $1',
          [item.id]
        );

        restockedItems.push({
          id: item.id,
          productId: item.product_id,
          variantId: item.variant_id,
          nameSnapshot: item.name_snapshot,
          quantity: item.return_quantity,
        });
      }

      await client.query('COMMIT');
      return restockedItems;
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error restocking return items:', error);
      throw new DatabaseError('Failed to restock items');
    } finally {
      client.release();
    }
  }

  // Receipt email logging
  async createMessageLog(entry: MessageLogEntry): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO message_log (channel, template, recipient, status, provider_message_id, error, via)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [entry.channel, entry.template, entry.recipient, entry.status, entry.providerMessageId ?? null, entry.error ?? null, entry.via ?? null]
      );
    } catch (error) {
      logger.error('Error writing message log:', error);
      throw new DatabaseError('Failed to write message log');
    }
  }

  async countPlatformMessagesSince(channel: 'email' | 'sms', since: Date): Promise<number> {
    try {
      const result = await this.pool.query(
        `SELECT COUNT(*)::int AS n FROM message_log WHERE channel = $1 AND via = 'platform' AND status = 'sent' AND created_at >= $2`,
        [channel, since]
      );
      return Number(result.rows[0]?.n ?? 0);
    } catch (error) {
      logger.error('Error counting platform messages:', error);
      throw new DatabaseError('Failed to count platform messages');
    }
  }

  async getMessageLogs(limit: number, offset: number): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM message_log ORDER BY created_at DESC LIMIT $1 OFFSET $2',
        [limit, offset]
      );
      return result.rows.map(mapMessageLogRow);
    } catch (error) {
      logger.error('Error getting message logs:', error);
      throw new DatabaseError('Failed to get message logs');
    }
  }

  async getMessageTemplates(): Promise<MessageTemplateRow[]> {
    try {
      const result = await this.pool.query('SELECT key, channel, subject, body, enabled FROM message_templates');
      return result.rows.map(mapMessageTemplateRow);
    } catch (error) {
      logger.error('Error getting message templates:', error);
      throw new DatabaseError('Failed to get message templates');
    }
  }

  async upsertMessageTemplate(t: MessageTemplateRow): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO message_templates (key, channel, subject, body, enabled)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id, key, channel)
         DO UPDATE SET subject = EXCLUDED.subject, body = EXCLUDED.body, enabled = EXCLUDED.enabled, updated_at = NOW()`,
        [t.key, t.channel, t.subject, t.body, t.enabled]
      );
    } catch (error) {
      logger.error('Error saving message template:', error);
      throw new DatabaseError('Failed to save message template');
    }
  }

  // SMS consent
  async getSmsConsent(phone: string): Promise<'opted_in' | 'opted_out' | null> {
    try {
      const result = await this.pool.query('SELECT status FROM sms_consent WHERE phone = $1', [phone]);
      return (result.rows[0]?.status as 'opted_in' | 'opted_out' | undefined) ?? null;
    } catch (error) {
      logger.error('Error getting SMS consent:', error);
      throw new DatabaseError('Failed to get SMS consent');
    }
  }

  async listSmsConsent(): Promise<Array<{ phone: string; status: 'opted_in' | 'opted_out' }>> {
    try {
      const result = await this.pool.query('SELECT phone, status FROM sms_consent');
      return result.rows;
    } catch (error) {
      logger.error('Error listing SMS consent:', error);
      throw new DatabaseError('Failed to list SMS consent');
    }
  }

  async setSmsConsent(phone: string, status: 'opted_in' | 'opted_out', source: string): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO sms_consent (phone, status, source) VALUES ($1, $2, $3)
         ON CONFLICT (org_id, phone) DO UPDATE SET status = EXCLUDED.status, source = EXCLUDED.source, updated_at = NOW()`,
        [phone, status, source]
      );
    } catch (error) {
      logger.error('Error setting SMS consent:', error);
      throw new DatabaseError('Failed to set SMS consent');
    }
  }

  async logReceiptEmail(data: any): Promise<any> {
    try {
      const result = await this.pool.query(
        `INSERT INTO receipt_emails (
          order_id, return_id, recipient_email, subject, receipt_type, status, sent_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING *`,
        [
          data.orderId,
          data.returnId,
          data.recipientEmail,
          data.subject,
          data.receiptType,
          data.status || 'sent',
          data.sentBy,
        ]
      );

      return result.rows[0];
    } catch (error) {
      logger.error('Error logging receipt email:', error);
      throw new DatabaseError('Failed to log receipt email');
    }
  }

  async getReceiptEmailHistory(orderId: string): Promise<any[]> {
    try {
      const result = await this.pool.query(
        `SELECT re.*, u.name as sent_by_name
         FROM receipt_emails re
         LEFT JOIN users u ON re.sent_by = u.id
         WHERE re.order_id = $1
         ORDER BY re.sent_at DESC`,
        [orderId]
      );

      return result.rows.map(r => ({
        id: r.id,
        orderId: r.order_id,
        recipientEmail: r.recipient_email,
        subject: r.subject,
        receiptType: r.receipt_type,
        status: r.status,
        sentBy: r.sent_by,
        sentByName: r.sent_by_name,
        sentAt: new Date(r.sent_at).getTime(),
      }));
    } catch (error) {
      logger.error('Error getting receipt email history:', error);
      throw new DatabaseError('Failed to get receipt email history');
    }
  }

  async searchOrders(filters: any): Promise<any[]> {
    try {
      let query = `
        SELECT o.*, 
               COUNT(oi.id) as item_count
        FROM orders o
        LEFT JOIN order_items oi ON o.id = oi.order_id
        WHERE 1=1
      `;
      const params: unknown[] = [];
      let paramIndex = 1;

      if (filters.query) {
        query += ` AND (o.id::text ILIKE $${paramIndex} OR o.customer_email ILIKE $${paramIndex})`;
        // Escaped for the same reason as the catalog search: unescaped, a `%`
        // matches every order, so a cashier looking up one receipt is handed
        // the entire sales history. `_` is subtler — it matches any single
        // character, so `a_a` quietly returns `ada`.
        params.push(`%${escapeLike(filters.query)}%`);
        paramIndex++;
      }
      if (filters.startDate) {
        query += ` AND o.created_at >= to_timestamp($${paramIndex++} / 1000.0)`;
        params.push(filters.startDate);
      }
      if (filters.endDate) {
        query += ` AND o.created_at <= to_timestamp($${paramIndex++} / 1000.0)`;
        params.push(filters.endDate);
      }
      if (filters.customerEmail) {
        query += ` AND o.customer_email = $${paramIndex++}`;
        params.push(filters.customerEmail);
      }
      if (filters.minAmount !== undefined) {
        query += ` AND o.total_cents >= $${paramIndex++}`;
        params.push(toCents(Number(filters.minAmount)));
      }
      if (filters.maxAmount !== undefined) {
        query += ` AND o.total_cents <= $${paramIndex++}`;
        params.push(toCents(Number(filters.maxAmount)));
      }
      if (filters.paymentMethod) {
        query += ` AND o.payment_method = $${paramIndex++}`;
        params.push(filters.paymentMethod);
      }
      // 'instore' is the sales rung at a register (no external source); anything else names a sender.
      if (filters.source === 'instore') {
        query += ' AND o.external_source IS NULL';
      } else if (filters.source) {
        query += ` AND o.external_source = $${paramIndex++}`;
        params.push(filters.source);
      }

      if (filters.campaignId) {
        query += ` AND o.campaign_id = $${paramIndex++}`;
        params.push(filters.campaignId);
      }

      query += ' GROUP BY o.id ORDER BY o.created_at DESC';

      if (filters.limit) {
        query += ` LIMIT $${paramIndex++}`;
        params.push(filters.limit);
      }
      if (filters.offset) {
        query += ` OFFSET $${paramIndex++}`;
        params.push(filters.offset);
      }

      const result = await this.pool.query(query, params);

      return result.rows.map(order => ({
        ...mapOrderRow(order),
        itemCount: parseInt(order.item_count),
      }));
    } catch (error) {
      logger.error('Error searching orders:', error);
      throw new DatabaseError('Failed to search orders');
    }
  }

  private mapReturnRow(row: any): any {
    return {
      id: row.id,
      originalOrderId: row.original_order_id,
      returnNumber: row.return_number,
      returnType: row.return_type,
      status: row.status,
      customerEmail: row.customer_email,
      customerPhone: row.customer_phone,
      customerId: row.customer_id,
      customerName: row.customer_name,
      subtotal: centsToDollars(row.subtotal_cents),
      taxTotal: centsToDollars(row.tax_total_cents),
      tip: centsToDollars(row.tip_cents ?? 0),
      total: centsToDollars(row.total_cents),
      refundMethod: row.refund_method,
      refundStatus: row.refund_status,
      refundProcessedAt: row.refund_processed_at ? new Date(row.refund_processed_at).getTime() : null,
      refundReference: row.refund_reference,
      storeCreditAmount: centsToDollars(row.store_credit_amount_cents ?? 0),
      storeCreditCode: row.store_credit_code,
      reasonCode: row.reason_code,
      reasonDetails: row.reason_details,
      internalNotes: row.internal_notes,
      restockItems: row.restock_items,
      restockingFee: centsToDollars(row.restocking_fee_cents ?? 0),
      createdBy: row.created_by,
      createdByName: row.created_by_name,
      approvedBy: row.approved_by,
      approvedByName: row.approved_by_name,
      originalOrderTotal: centsToDollarsOrNull(row.original_order_total_cents),
      createdAt: new Date(row.created_at).getTime(),
      updatedAt: new Date(row.updated_at).getTime(),
      registerId: row.register_id ?? null,
      cashierUserId: row.cashier_user_id ?? null,
      overrideByUserId: row.override_by_user_id ?? null,
    };
  }

  // ===== Discount Types Operations =====
  
  async getAllDiscountTypes(): Promise<any[]> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM discount_types ORDER BY display_order, name'
      );
      return result.rows.map(r => this.mapDiscountTypeRow(r));
    } catch (error) {
      logger.error('Error getting discount types:', error);
      throw new DatabaseError('Failed to get discount types');
    }
  }

  async getDiscountTypesForPOS(): Promise<any[]> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM discount_types WHERE is_active = true AND show_in_pos = true ORDER BY display_order, name'
      );
      return result.rows.map(r => this.mapDiscountTypeRow(r));
    } catch (error) {
      logger.error('Error getting POS discount types:', error);
      throw new DatabaseError('Failed to get discount types');
    }
  }

  async getDiscountTypeById(id: string): Promise<any | null> {
    try {
      const result = await this.pool.query('SELECT * FROM discount_types WHERE id = $1', [id]);
      return result.rows[0] ? this.mapDiscountTypeRow(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error getting discount type:', error);
      throw new DatabaseError('Failed to get discount type');
    }
  }

  async createDiscountType(data: any): Promise<any> {
    try {
      const result = await this.pool.query(
        `INSERT INTO discount_types (
          name, description, code, discount_type, discount_value_scaled,
          min_purchase_cents, max_discount_cents, applies_to, applicable_ids,
          requires_approval, approval_threshold_cents, requires_employee_id,
          display_order, color, icon, show_in_pos, is_active
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
        RETURNING *`,
        [
          data.name, data.description, data.code, data.discountType, toCents(Number(data.discountValue)),
          toCents(Number(data.minPurchase || 0)), toCentsOrNull(data.maxDiscount), data.appliesTo || 'all', data.applicableIds || [],
          data.requiresApproval || false, toCentsOrNull(data.approvalThreshold), data.requiresEmployeeId || false,
          data.displayOrder || 0, data.color || 'gray', data.icon, data.showInPos !== false, data.isActive !== false
        ]
      );
      return this.mapDiscountTypeRow(result.rows[0]);
    } catch (error) {
      logger.error('Error creating discount type:', error);
      throw new DatabaseError('Failed to create discount type');
    }
  }

  async updateDiscountType(id: string, data: any): Promise<any | null> {
    try {
      const fields: string[] = [];
      const values: unknown[] = [];
      let idx = 1;

      if (data.name !== undefined) { fields.push(`name = $${idx++}`); values.push(data.name); }
      if (data.description !== undefined) { fields.push(`description = $${idx++}`); values.push(data.description); }
      if (data.code !== undefined) { fields.push(`code = $${idx++}`); values.push(data.code); }
      if (data.discountType !== undefined) { fields.push(`discount_type = $${idx++}`); values.push(data.discountType); }
      if (data.discountValue !== undefined) { fields.push(`discount_value_scaled = $${idx++}`); values.push(toCentsOrNull(data.discountValue)); }
      if (data.minPurchase !== undefined) { fields.push(`min_purchase_cents = $${idx++}`); values.push(toCentsOrNull(data.minPurchase)); }
      if (data.maxDiscount !== undefined) { fields.push(`max_discount_cents = $${idx++}`); values.push(toCentsOrNull(data.maxDiscount)); }
      if (data.appliesTo !== undefined) { fields.push(`applies_to = $${idx++}`); values.push(data.appliesTo); }
      if (data.applicableIds !== undefined) { fields.push(`applicable_ids = $${idx++}`); values.push(data.applicableIds); }
      if (data.requiresApproval !== undefined) { fields.push(`requires_approval = $${idx++}`); values.push(data.requiresApproval); }
      if (data.approvalThreshold !== undefined) { fields.push(`approval_threshold_cents = $${idx++}`); values.push(toCentsOrNull(data.approvalThreshold)); }
      if (data.requiresEmployeeId !== undefined) { fields.push(`requires_employee_id = $${idx++}`); values.push(data.requiresEmployeeId); }
      if (data.displayOrder !== undefined) { fields.push(`display_order = $${idx++}`); values.push(data.displayOrder); }
      if (data.color !== undefined) { fields.push(`color = $${idx++}`); values.push(data.color); }
      if (data.icon !== undefined) { fields.push(`icon = $${idx++}`); values.push(data.icon); }
      if (data.showInPos !== undefined) { fields.push(`show_in_pos = $${idx++}`); values.push(data.showInPos); }
      if (data.isActive !== undefined) { fields.push(`is_active = $${idx++}`); values.push(data.isActive); }

      if (fields.length === 0) return this.getDiscountTypeById(id);

      fields.push(`updated_at = NOW()`);
      values.push(id);

      const result = await this.pool.query(
        `UPDATE discount_types SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
        values
      );
      return result.rows[0] ? this.mapDiscountTypeRow(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error updating discount type:', error);
      throw new DatabaseError('Failed to update discount type');
    }
  }

  async deleteDiscountType(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query('DELETE FROM discount_types WHERE id = $1 RETURNING id', [id]);
      return result.rows.length > 0;
    } catch (error) {
      logger.error('Error deleting discount type:', error);
      throw new DatabaseError('Failed to delete discount type');
    }
  }

  private mapDiscountTypeRow(row: any): any {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      code: row.code,
      discountType: row.discount_type,
      discountValue: centsToDollars(row.discount_value_scaled),
      minPurchase: centsToDollars(row.min_purchase_cents || 0),
      maxDiscount: centsToDollarsOrNull(row.max_discount_cents),
      appliesTo: row.applies_to,
      applicableIds: row.applicable_ids || [],
      requiresApproval: row.requires_approval,
      approvalThreshold: centsToDollarsOrNull(row.approval_threshold_cents),
      requiresEmployeeId: row.requires_employee_id,
      displayOrder: row.display_order,
      color: row.color,
      icon: row.icon,
      showInPos: row.show_in_pos,
      isActive: row.is_active,
      createdAt: new Date(row.created_at).getTime(),
      updatedAt: new Date(row.updated_at).getTime(),
    };
  }

  // ===== Promo Codes Operations =====

  async getAllPromoCodes(): Promise<any[]> {
    try {
      const result = await this.pool.query(
        'SELECT pc.*, u.name as created_by_name FROM promo_codes pc LEFT JOIN users u ON pc.created_by = u.id ORDER BY pc.created_at DESC'
      );
      return result.rows.map(r => this.mapPromoCodeRow(r));
    } catch (error) {
      logger.error('Error getting promo codes:', error);
      throw new DatabaseError('Failed to get promo codes');
    }
  }

  async getPromoCodeById(id: string): Promise<any | null> {
    try {
      const result = await this.pool.query('SELECT * FROM promo_codes WHERE id = $1', [id]);
      return result.rows[0] ? this.mapPromoCodeRow(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error getting promo code:', error);
      throw new DatabaseError('Failed to get promo code');
    }
  }

  async getPromoCodeByCode(code: string): Promise<any | null> {
    try {
      const result = await this.pool.query('SELECT * FROM promo_codes WHERE UPPER(code) = $1', [code.toUpperCase()]);
      return result.rows[0] ? this.mapPromoCodeRow(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error getting promo code by code:', error);
      throw new DatabaseError('Failed to get promo code');
    }
  }

  async createPromoCode(data: any): Promise<any> {
    try {
      const result = await this.pool.query(
        `INSERT INTO promo_codes (
          code, name, description, discount_type, discount_value_scaled,
          buy_quantity, get_quantity, get_product_id,
          min_purchase_cents, max_discount_cents, min_items,
          applies_to, applicable_ids, excluded_ids,
          first_order_only, specific_customers, customer_groups,
          max_uses, max_uses_per_customer,
          starts_at, expires_at, stackable, priority, is_active, created_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
        RETURNING *`,
        [
          data.code.toUpperCase(), data.name, data.description, data.discountType, toCents(Number(data.discountValue)),
          data.buyQuantity, data.getQuantity, data.getProductId,
          toCents(Number(data.minPurchase || 0)), toCentsOrNull(data.maxDiscount), data.minItems || 0,
          data.appliesTo || 'all', data.applicableIds || [], data.excludedIds || [],
          data.firstOrderOnly || false, data.specificCustomers || [], data.customerGroups || [],
          data.maxUses, data.maxUsesPerCustomer || 1,
          new Date(data.startsAt), data.expiresAt ? new Date(data.expiresAt) : null,
          data.stackable || false, data.priority || 0, data.isActive !== false, data.createdBy
        ]
      );
      return this.mapPromoCodeRow(result.rows[0]);
    } catch (error) {
      logger.error('Error creating promo code:', error);
      throw new DatabaseError('Failed to create promo code');
    }
  }

  async updatePromoCode(id: string, data: any): Promise<any | null> {
    try {
      const fields: string[] = [];
      const values: unknown[] = [];
      let idx = 1;

      if (data.code !== undefined) { fields.push(`code = $${idx++}`); values.push(data.code.toUpperCase()); }
      if (data.name !== undefined) { fields.push(`name = $${idx++}`); values.push(data.name); }
      if (data.description !== undefined) { fields.push(`description = $${idx++}`); values.push(data.description); }
      if (data.discountType !== undefined) { fields.push(`discount_type = $${idx++}`); values.push(data.discountType); }
      if (data.discountValue !== undefined) { fields.push(`discount_value_scaled = $${idx++}`); values.push(toCentsOrNull(data.discountValue)); }
      if (data.minPurchase !== undefined) { fields.push(`min_purchase_cents = $${idx++}`); values.push(toCentsOrNull(data.minPurchase)); }
      if (data.maxDiscount !== undefined) { fields.push(`max_discount_cents = $${idx++}`); values.push(toCentsOrNull(data.maxDiscount)); }
      if (data.maxUses !== undefined) { fields.push(`max_uses = $${idx++}`); values.push(data.maxUses); }
      if (data.maxUsesPerCustomer !== undefined) { fields.push(`max_uses_per_customer = $${idx++}`); values.push(data.maxUsesPerCustomer); }
      if (data.startsAt !== undefined) { fields.push(`starts_at = $${idx++}`); values.push(new Date(data.startsAt)); }
      if (data.expiresAt !== undefined) { fields.push(`expires_at = $${idx++}`); values.push(data.expiresAt ? new Date(data.expiresAt) : null); }
      if (data.isActive !== undefined) { fields.push(`is_active = $${idx++}`); values.push(data.isActive); }
      if (data.stackable !== undefined) { fields.push(`stackable = $${idx++}`); values.push(data.stackable); }
      if (data.minItems !== undefined) { fields.push(`min_items = $${idx++}`); values.push(data.minItems); }
      if (data.firstOrderOnly !== undefined) { fields.push(`first_order_only = $${idx++}`); values.push(data.firstOrderOnly); }
      if (data.specificCustomers !== undefined) { fields.push(`specific_customers = $${idx++}`); values.push(data.specificCustomers); }
      if (data.appliesTo !== undefined) { fields.push(`applies_to = $${idx++}`); values.push(data.appliesTo); }
      if (data.applicableIds !== undefined) { fields.push(`applicable_ids = $${idx++}`); values.push(data.applicableIds); }
      if (data.excludedIds !== undefined) { fields.push(`excluded_ids = $${idx++}`); values.push(data.excludedIds); }
      if (data.buyQuantity !== undefined) { fields.push(`buy_quantity = $${idx++}`); values.push(data.buyQuantity); }
      if (data.getQuantity !== undefined) { fields.push(`get_quantity = $${idx++}`); values.push(data.getQuantity); }
      if (data.getProductId !== undefined) { fields.push(`get_product_id = $${idx++}`); values.push(data.getProductId); }
      if (data.customerGroups !== undefined) { fields.push(`customer_groups = $${idx++}`); values.push(data.customerGroups); }
      if (data.priority !== undefined) { fields.push(`priority = $${idx++}`); values.push(data.priority); }

      if (fields.length === 0) return this.getPromoCodeById(id);

      fields.push(`updated_at = NOW()`);
      values.push(id);

      const result = await this.pool.query(
        `UPDATE promo_codes SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
        values
      );
      return result.rows[0] ? this.mapPromoCodeRow(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error updating promo code:', error);
      throw new DatabaseError('Failed to update promo code');
    }
  }

  async deletePromoCode(id: string): Promise<boolean> {
    try {
      const result = await this.pool.query('DELETE FROM promo_codes WHERE id = $1 RETURNING id', [id]);
      return result.rows.length > 0;
    } catch (error) {
      logger.error('Error deleting promo code:', error);
      throw new DatabaseError('Failed to delete promo code');
    }
  }

  async incrementPromoCodeUsage(id: string): Promise<void> {
    try {
      await this.pool.query(
        'UPDATE promo_codes SET current_uses = current_uses + 1, updated_at = NOW() WHERE id = $1',
        [id]
      );
    } catch (error) {
      logger.error('Error incrementing promo code usage:', error);
      throw new DatabaseError('Failed to increment promo code usage');
    }
  }

  async getPromoCodeUsageByCustomer(promoCodeId: string, customerId: string): Promise<number> {
    try {
      const result = await this.pool.query(
        'SELECT COUNT(*) FROM discount_usage WHERE promo_code_id = $1 AND customer_id = $2',
        [promoCodeId, customerId]
      );
      return parseInt(result.rows[0].count);
    } catch (error) {
      logger.error('Error getting promo code usage by customer:', error);
      throw new DatabaseError('Failed to get promo code usage');
    }
  }

  private mapPromoCodeRow(row: any): any {
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      description: row.description,
      discountType: row.discount_type,
      discountValue: centsToDollars(row.discount_value_scaled),
      buyQuantity: row.buy_quantity,
      getQuantity: row.get_quantity,
      getProductId: row.get_product_id,
      minPurchase: centsToDollars(row.min_purchase_cents || 0),
      maxDiscount: centsToDollarsOrNull(row.max_discount_cents),
      minItems: row.min_items || 0,
      appliesTo: row.applies_to,
      applicableIds: row.applicable_ids || [],
      excludedIds: row.excluded_ids || [],
      firstOrderOnly: row.first_order_only,
      specificCustomers: row.specific_customers || [],
      customerGroups: row.customer_groups || [],
      maxUses: row.max_uses,
      maxUsesPerCustomer: row.max_uses_per_customer,
      currentUses: row.current_uses || 0,
      startsAt: new Date(row.starts_at).getTime(),
      expiresAt: row.expires_at ? new Date(row.expires_at).getTime() : null,
      stackable: row.stackable,
      priority: row.priority,
      isActive: row.is_active,
      createdBy: row.created_by,
      createdByName: row.created_by_name,
      createdAt: new Date(row.created_at).getTime(),
      updatedAt: new Date(row.updated_at).getTime(),
    };
  }

  // ===== Employee Discounts Operations =====

  async getAllEmployeeDiscounts(): Promise<any[]> {
    try {
      const result = await this.pool.query(
        `SELECT ed.*, u.name as user_name, u.email as user_email, a.name as approved_by_name
         FROM employee_discounts ed
         LEFT JOIN users u ON ed.user_id = u.id
         LEFT JOIN users a ON ed.approved_by = a.id
         ORDER BY ed.created_at DESC`
      );
      return result.rows.map(r => this.mapEmployeeDiscountRow(r));
    } catch (error) {
      logger.error('Error getting employee discounts:', error);
      throw new DatabaseError('Failed to get employee discounts');
    }
  }

  async getEmployeeDiscountByUser(userId: string): Promise<any | null> {
    try {
      const result = await this.pool.query(
        `SELECT ed.*, u.name as user_name, u.email as user_email
         FROM employee_discounts ed
         LEFT JOIN users u ON ed.user_id = u.id
         WHERE ed.user_id = $1`,
        [userId]
      );
      return result.rows[0] ? this.mapEmployeeDiscountRow(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error getting employee discount:', error);
      throw new DatabaseError('Failed to get employee discount');
    }
  }

  async upsertEmployeeDiscount(data: any): Promise<any> {
    try {
      const result = await this.pool.query(
        `INSERT INTO employee_discounts (
          user_id, discount_percentage, max_discount_amount_cents,
          requires_manager_approval_above_cents, allowed_categories,
          is_active, approved_by, approved_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, to_timestamp($8 / 1000.0))
        ON CONFLICT (user_id) DO UPDATE SET
          discount_percentage = EXCLUDED.discount_percentage,
          max_discount_amount_cents = EXCLUDED.max_discount_amount_cents,
          requires_manager_approval_above_cents = EXCLUDED.requires_manager_approval_above_cents,
          allowed_categories = EXCLUDED.allowed_categories,
          is_active = EXCLUDED.is_active,
          approved_by = EXCLUDED.approved_by,
          approved_at = EXCLUDED.approved_at,
          updated_at = NOW()
        RETURNING *`,
        [
          data.userId, data.discountPercentage || 10, toCentsOrNull(data.maxDiscountAmount),
          toCentsOrNull(data.requiresManagerApprovalAbove), data.allowedCategories || [],
          data.isActive !== false, data.approvedBy, data.approvedAt
        ]
      );
      return this.mapEmployeeDiscountRow(result.rows[0]);
    } catch (error) {
      logger.error('Error upserting employee discount:', error);
      throw new DatabaseError('Failed to create/update employee discount');
    }
  }

  async deleteEmployeeDiscount(userId: string): Promise<boolean> {
    try {
      const result = await this.pool.query(
        'DELETE FROM employee_discounts WHERE user_id = $1 RETURNING id',
        [userId]
      );
      return result.rows.length > 0;
    } catch (error) {
      logger.error('Error deleting employee discount:', error);
      throw new DatabaseError('Failed to delete employee discount');
    }
  }

  private mapEmployeeDiscountRow(row: any): any {
    return {
      id: row.id,
      userId: row.user_id,
      userName: row.user_name,
      userEmail: row.user_email,
      discountPercentage: parseFloat(row.discount_percentage),
      maxDiscountAmount: centsToDollarsOrNull(row.max_discount_amount_cents),
      currentMonthUsage: centsToDollars(row.current_month_usage_cents || 0),
      lastResetAt: row.last_reset_at ? new Date(row.last_reset_at).getTime() : null,
      requiresManagerApprovalAbove: centsToDollarsOrNull(row.requires_manager_approval_above_cents),
      allowedCategories: row.allowed_categories || [],
      isActive: row.is_active,
      approvedBy: row.approved_by,
      approvedByName: row.approved_by_name,
      approvedAt: row.approved_at ? new Date(row.approved_at).getTime() : null,
      createdAt: new Date(row.created_at).getTime(),
      updatedAt: new Date(row.updated_at).getTime(),
    };
  }

  // ===== Discount Usage Operations =====

  async getDiscountUsage(filters?: { orderId?: string; customerId?: string; startDate?: number; endDate?: number }): Promise<any[]> {
    try {
      let query = `
        SELECT du.*, u.name as applied_by_name, a.name as approved_by_name
        FROM discount_usage du
        LEFT JOIN users u ON du.applied_by = u.id
        LEFT JOIN users a ON du.approved_by = a.id
        WHERE 1=1
      `;
      const params: unknown[] = [];
      let idx = 1;

      if (filters?.orderId) {
        query += ` AND du.order_id = $${idx++}`;
        params.push(filters.orderId);
      }
      if (filters?.customerId) {
        query += ` AND du.customer_id = $${idx++}`;
        params.push(filters.customerId);
      }
      if (filters?.startDate) {
        query += ` AND du.applied_at >= to_timestamp($${idx++} / 1000.0)`;
        params.push(filters.startDate);
      }
      if (filters?.endDate) {
        query += ` AND du.applied_at <= to_timestamp($${idx++} / 1000.0)`;
        params.push(filters.endDate);
      }

      query += ' ORDER BY du.applied_at DESC LIMIT 500';

      const result = await this.pool.query(query, params);
      return result.rows.map(r => ({
        id: r.id,
        orderId: r.order_id,
        quoteId: r.quote_id,
        discountSource: r.discount_source,
        discountTypeId: r.discount_type_id,
        promoCodeId: r.promo_code_id,
        employeeDiscountId: r.employee_discount_id,
        discountCode: r.discount_code,
        discountName: r.discount_name,
        discountType: r.discount_type,
        discountValue: centsToDollarsOrNull(r.discount_value_scaled),
        discountAmount: centsToDollars(r.discount_amount_cents),
        manualReason: r.manual_reason,
        customerId: r.customer_id,
        customerEmail: r.customer_email,
        requiresApproval: r.requires_approval,
        approvedBy: r.approved_by,
        approvedByName: r.approved_by_name,
        approvalStatus: r.approval_status,
        appliedBy: r.applied_by,
        appliedByName: r.applied_by_name,
        appliedAt: new Date(r.applied_at).getTime(),
      }));
    } catch (error) {
      logger.error('Error getting discount usage:', error);
      throw new DatabaseError('Failed to get discount usage');
    }
  }

  async logDiscountUsage(data: any): Promise<any> {
    try {
      const result = await this.pool.query(
        `INSERT INTO discount_usage (
          order_id, quote_id, discount_source,
          discount_type_id, promo_code_id, employee_discount_id,
          discount_code, discount_name, discount_type, discount_value_scaled, discount_amount_cents,
          manual_reason, customer_id, customer_email,
          requires_approval, approved_by, approval_status, applied_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
        RETURNING *`,
        [
          data.orderId, data.quoteId, data.discountSource,
          data.discountTypeId, data.promoCodeId, data.employeeDiscountId,
          data.discountCode, data.discountName, data.discountType, toCentsOrNull(data.discountValue), toCents(Number(data.discountAmount)),
          data.manualReason, data.customerId, data.customerEmail,
          data.requiresApproval || false, data.approvedBy, data.approvalStatus || 'none', data.appliedBy
        ]
      );
      const { discount_value_scaled, discount_amount_cents, ...rest } = result.rows[0];
      return {
        ...rest,
        discount_value: centsToDollarsOrNull(discount_value_scaled),
        discount_amount: centsToDollars(discount_amount_cents),
      };
    } catch (error) {
      logger.error('Error logging discount usage:', error);
      throw new DatabaseError('Failed to log discount usage');
    }
  }

  async getDiscountStats(filters?: { startDate?: number; endDate?: number }): Promise<any> {
    try {
      let whereClause = '';
      const params: unknown[] = [];

      if (filters?.startDate) {
        whereClause += ' AND applied_at >= to_timestamp($1 / 1000.0)';
        params.push(filters.startDate);
      }
      if (filters?.endDate) {
        whereClause += ` AND applied_at <= to_timestamp($${params.length + 1} / 1000.0)`;
        params.push(filters.endDate);
      }

      const result = await this.pool.query(
        `SELECT
          COUNT(*) as total_discounts,
          COALESCE(SUM(discount_amount_cents), 0) as total_discount_amount,
          COUNT(CASE WHEN discount_source = 'promo_code' THEN 1 END) as promo_code_count,
          COALESCE(SUM(CASE WHEN discount_source = 'promo_code' THEN discount_amount_cents ELSE 0 END), 0) as promo_code_amount,
          COUNT(CASE WHEN discount_source = 'quick_discount' THEN 1 END) as quick_discount_count,
          COALESCE(SUM(CASE WHEN discount_source = 'quick_discount' THEN discount_amount_cents ELSE 0 END), 0) as quick_discount_amount,
          COUNT(CASE WHEN discount_source = 'employee' THEN 1 END) as employee_discount_count,
          COALESCE(SUM(CASE WHEN discount_source = 'employee' THEN discount_amount_cents ELSE 0 END), 0) as employee_discount_amount,
          COUNT(CASE WHEN discount_source = 'manual' THEN 1 END) as manual_discount_count,
          COALESCE(SUM(CASE WHEN discount_source = 'manual' THEN discount_amount_cents ELSE 0 END), 0) as manual_discount_amount
        FROM discount_usage
        WHERE 1=1 ${whereClause}`,
        params
      );

      const stats = result.rows[0];
      return {
        totalDiscounts: parseInt(stats.total_discounts),
        totalDiscountAmount: centsToDollars(stats.total_discount_amount),
        promoCodeCount: parseInt(stats.promo_code_count),
        promoCodeAmount: centsToDollars(stats.promo_code_amount),
        quickDiscountCount: parseInt(stats.quick_discount_count),
        quickDiscountAmount: centsToDollars(stats.quick_discount_amount),
        employeeDiscountCount: parseInt(stats.employee_discount_count),
        employeeDiscountAmount: centsToDollars(stats.employee_discount_amount),
        manualDiscountCount: parseInt(stats.manual_discount_count),
        manualDiscountAmount: centsToDollars(stats.manual_discount_amount),
      };
    } catch (error) {
      logger.error('Error getting discount stats:', error);
      throw new DatabaseError('Failed to get discount stats');
    }
  }

  // ===== Reporting Aggregations =====
  //
  // Summed in SQL rather than in the API. The reports screens used to fetch
  // every order and add them up in the browser, which is why the list adapters
  // still have no LIMIT: capping them would not have slowed those pages down,
  // it would have made them report a fraction of the day's takings as the whole.
  //
  // Timestamps are compared with `to_timestamp(ms / 1000.0)`, matching
  // `getDiscountStats` and the way the row mappers read `created_at` back. Both
  // ends are inclusive; the service decides what instant a date means.
  //
  // `RegisterFilter` narrows every one of these, threaded through as an
  // additional, optional predicate starting at whatever `$n` the query's own
  // parameters leave off. `locationIds` is always expressed as a subquery
  // against `registers` rather than an extra JOIN, so it applies uniformly
  // whether or not the query already joins that table. Unlike the SQLite
  // adapter's `?` placeholders, a `$n` placeholder can be referenced more than
  // once in a query without repeating the value in the params array — used by
  // `getPaymentMix` below, whose two UNION branches share one filter clause.

  /**
   * Builds ` AND ...` fragments for a {@link RegisterFilter}, `$n`-parameterised
   * starting at `nextIndex`.
   *
   * `registerCol`/`cashierCol` are the columns on the query's own rows —
   * `o.register_id`, `r.id`, `s.register_id`, whatever the caller already
   * joined to. An empty array in the filter is treated as "not filtering on
   * this field", same as `undefined`.
   */
  private registerFilterSQL(
    filter: RegisterFilter | undefined,
    registerCol: string,
    cashierCol: string | undefined,
    nextIndex: number,
    orderIdCol?: string
  ): { clause: string; params: unknown[]; nextIndex: number } {
    const parts: string[] = [];
    const params: unknown[] = [];
    let idx = nextIndex;

    if (filter?.registerIds?.length) {
      parts.push(`${registerCol} = ANY($${idx}::uuid[])`);
      params.push(filter.registerIds);
      idx += 1;
    }
    if (filter?.locationIds?.length) {
      parts.push(
        `${registerCol} IN (SELECT id FROM registers WHERE location_id = ANY($${idx}::uuid[]))`
      );
      params.push(filter.locationIds);
      idx += 1;
    }
    if (cashierCol && filter?.cashierUserIds?.length) {
      parts.push(`${cashierCol} = ANY($${idx}::uuid[])`);
      params.push(filter.cashierUserIds);
      idx += 1;
    }
    // A refund follows the campaign of the sale it came from.
    if (orderIdCol && filter?.campaignId) {
      parts.push(`${orderIdCol} IN (SELECT id FROM orders WHERE campaign_id = $${idx}::uuid)`);
      params.push(filter.campaignId);
      idx += 1;
    }

    return { clause: parts.length ? ` AND ${parts.join(' AND ')}` : '', params, nextIndex: idx };
  }

  async getSalesTotals(range: ReportRange, filter?: RegisterFilter): Promise<SalesTotals> {
    try {
      const { clause, params: filterParams } = this.registerFilterSQL(
        filter,
        'register_id',
        'cashier_user_id',
        3,
        'id'
      );
      const result = await this.pool.query(
        `SELECT
           COUNT(*) as order_count,
           COALESCE(SUM(subtotal_cents - gift_card_sold_cents - donation_cents), 0) as gross,
           COALESCE(SUM(discount_total_cents), 0) as discounts,
           COALESCE(SUM(tax_total_cents), 0) as tax,
           COALESCE(SUM(total_cents - tip_cents - gift_card_sold_cents - donation_cents), 0) as net,
           COALESCE(SUM(tip_cents), 0) as tips,
           COALESCE(SUM(donation_cents), 0) as donations
         FROM orders
         WHERE created_at >= to_timestamp($1 / 1000.0)
           AND created_at <= to_timestamp($2 / 1000.0)${zoneRangeSql(range, 'created_at', 'register_id', postgresTs)}${clause}`,
        [...paddedBounds(range), ...filterParams]
      );

      const row = result.rows[0];
      return {
        orderCount: parseInt(row.order_count, 10),
        gross: centsToDollars(row.gross),
        discounts: centsToDollars(row.discounts),
        tax: centsToDollars(row.tax),
        tips: centsToDollars(row.tips),
        donations: centsToDollars(row.donations),
        net: centsToDollars(row.net),
      };
    } catch (error) {
      logger.error('Error getting sales totals:', error);
      throw new DatabaseError('Failed to get sales totals');
    }
  }

  async getSalesByDay(range: ReportRange, filter?: RegisterFilter): Promise<SalesByDay[]> {
    try {
      const { clause, params: filterParams } = this.registerFilterSQL(
        filter,
        'register_id',
        'cashier_user_id',
        3
      );
      const result = await this.pool.query(
        `SELECT
           EXTRACT(EPOCH FROM created_at) * 1000 as created_at_ms,
           (SELECT l.timezone FROM registers r JOIN locations l ON l.id = r.location_id WHERE r.id = orders.register_id) as tz,
           subtotal_cents - gift_card_sold_cents - donation_cents as gross,
           total_cents - tip_cents - gift_card_sold_cents - donation_cents as net
         FROM orders
         WHERE created_at >= to_timestamp($1 / 1000.0)
           AND created_at <= to_timestamp($2 / 1000.0)${zoneRangeSql(range, 'created_at', 'register_id', postgresTs)}${clause}`,
        [...paddedBounds(range), ...filterParams]
      );
      const timezone = ((await this.getSettings()) as { timezone?: string } | null)?.timezone;

      return bucketOrdersByLocalDay(
        result.rows.map((row) => ({
          createdAt: Math.round(parseFloat(row.created_at_ms)),
          grossCents: Number(row.gross ?? 0),
          netCents: Number(row.net ?? 0),
          timezone: row.tz as string | null,
        })),
        timezone
      );
    } catch (error) {
      logger.error('Error getting sales by day:', error);
      throw new DatabaseError('Failed to get sales by day');
    }
  }

  async getTaxByRate(range: ReportRange, filter?: RegisterFilter): Promise<TaxByRateRow[]> {
    try {
      const { clause, params: filterParams } = this.registerFilterSQL(
        filter,
        'o.register_id',
        'o.cashier_user_id',
        3
      );
      // Grouped on the snapshot columns, so a rate renamed or repriced mid-range reports as two rows.
      const result = await this.pool.query(
        `SELECT
           t.name AS name,
           t.rate_bps AS rate_bps,
           COUNT(DISTINCT t.order_id) AS order_count,
           COALESCE(SUM(t.taxable_cents), 0) AS taxable,
           COALESCE(SUM(t.tax_cents), 0) AS tax
         FROM order_tax_lines t
         JOIN orders o ON o.id = t.order_id
         WHERE o.created_at >= to_timestamp($1 / 1000.0)
           AND o.created_at <= to_timestamp($2 / 1000.0)${zoneRangeSql(range, 'o.created_at', 'o.register_id', postgresTs)}${clause}
         GROUP BY t.name, t.rate_bps
         ORDER BY t.name, t.rate_bps`,
        [...paddedBounds(range), ...filterParams]
      );

      return result.rows.map((row) => ({
        name: row.name as string,
        rateBps: Number(row.rate_bps),
        orderCount: Number(row.order_count),
        taxableAmount: centsToDollars(row.taxable),
        taxAmount: centsToDollars(row.tax),
      }));
    } catch (error) {
      logger.error('Error getting tax by rate:', error);
      throw new DatabaseError('Failed to get tax by rate');
    }
  }

  async getTopProducts(
    range: ReportRange,
    limit: number,
    filter?: RegisterFilter
  ): Promise<TopProduct[]> {
    try {
      // `name_snapshot`, not a join to `products`: the name as sold is what the
      // report is about, and a product renamed or deleted since must not change
      // or vanish from a period that has already been reported on. MIN() picks
      // one deterministically when a product was renamed mid-range.
      const { clause, params: filterParams, nextIndex } = this.registerFilterSQL(
        filter,
        'o.register_id',
        'o.cashier_user_id',
        3
      );
      const result = await this.pool.query(
        `SELECT
           oi.product_id,
           MIN(oi.name_snapshot) as name,
           COALESCE(SUM(oi.quantity), 0) as quantity,
           COALESCE(SUM(oi.line_total_cents), 0) as revenue
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         WHERE o.created_at >= to_timestamp($1 / 1000.0)
           AND o.created_at <= to_timestamp($2 / 1000.0)${zoneRangeSql(range, 'o.created_at', 'o.register_id', postgresTs)}
           AND oi.product_id NOT IN ('${GIFT_CARD_LINE_ID}', '${DONATION_LINE_ID}')${clause}
         GROUP BY oi.product_id
         ORDER BY revenue DESC, quantity DESC
         LIMIT $${nextIndex}`,
        [...paddedBounds(range), ...filterParams, limit]
      );

      return result.rows.map((row) => ({
        productId: row.product_id as string,
        name: row.name as string,
        quantity: parseInt(row.quantity, 10),
        revenue: centsToDollars(row.revenue),
      }));
    } catch (error) {
      logger.error('Error getting top products:', error);
      throw new DatabaseError('Failed to get top products');
    }
  }

  async getMarginRows(range: ReportRange): Promise<MarginRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT oi.product_id, MIN(oi.name_snapshot) AS name,
           COALESCE(SUM(oi.quantity), 0) AS quantity,
           COALESCE(SUM(oi.line_total_cents), 0) AS revenue_cents,
           COALESCE(SUM(CASE WHEN pv.unit_cost_cents IS NOT NULL THEN oi.quantity ELSE 0 END), 0) AS costed_quantity,
           COALESCE(SUM(CASE WHEN pv.unit_cost_cents IS NOT NULL THEN oi.line_total_cents ELSE 0 END), 0) AS costed_revenue_cents,
           COALESCE(SUM(CASE WHEN pv.unit_cost_cents IS NOT NULL THEN oi.quantity * pv.unit_cost_cents ELSE 0 END), 0) AS cost_cents
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         LEFT JOIN product_variants pv ON pv.id = oi.variant_id
         WHERE o.created_at >= to_timestamp($1 / 1000.0)
           AND o.created_at <= to_timestamp($2 / 1000.0)${zoneRangeSql(range, 'o.created_at', 'o.register_id', postgresTs)}
           AND oi.product_id NOT IN ('${GIFT_CARD_LINE_ID}', '${DONATION_LINE_ID}')
         GROUP BY oi.product_id
         ORDER BY revenue_cents DESC`,
        [...paddedBounds(range)]
      );
      return result.rows.map(marginRowFromRow);
    } catch (error) {
      logger.error('Error getting margin rows:', error);
      throw new DatabaseError('Failed to get margin');
    }
  }

  async getPaymentMix(range: ReportRange, filter?: RegisterFilter): Promise<PaymentMix[]> {
    try {
      // Two sources, deliberately. `payments` carries the split-tender breakdown
      // and is the truth for anything sold since it existed, but orders taken
      // before that migration have no rows there at all — reading only
      // `payments` would report a shop's entire history before the upgrade as
      // having been paid by nothing. Those orders fall back to their own
      // denormalised `payment_method`, and the NOT EXISTS keeps a split sale
      // from being counted twice.
      //
      // `$3`+ (the filter clause) is written once and referenced from both
      // UNION branches — a `$n` placeholder, unlike SQLite's `?`, can be
      // reused without repeating the value in the params array.
      const { clause, params: filterParams } = this.registerFilterSQL(
        filter,
        'o.register_id',
        'o.cashier_user_id',
        3
      );
      const result = await this.pool.query(
        `SELECT MAX(method) as method, COUNT(*) as count, COALESCE(SUM(amount), 0) as amount
         FROM (
           SELECT ${TENDER_GROUP_SQL.key} as gkey, ${TENDER_GROUP_SQL.label} as method, p.amount_cents as amount
           FROM payments p
           JOIN orders o ON o.id = p.order_id
           WHERE o.created_at >= to_timestamp($1 / 1000.0)
             AND o.created_at <= to_timestamp($2 / 1000.0)${zoneRangeSql(range, 'o.created_at', 'o.register_id', postgresTs)}${clause}
           UNION ALL
           SELECT ${ORDER_GROUP_SQL.key} as gkey, ${ORDER_GROUP_SQL.label} as method, o.total_cents as amount
           FROM orders o
           WHERE o.created_at >= to_timestamp($1 / 1000.0)
             AND o.created_at <= to_timestamp($2 / 1000.0)${zoneRangeSql(range, 'o.created_at', 'o.register_id', postgresTs)}${clause}
             AND NOT EXISTS (SELECT 1 FROM payments p2 WHERE p2.order_id = o.id)
         ) mix
         GROUP BY gkey
         ORDER BY amount DESC, method`,
        [...paddedBounds(range), ...filterParams]
      );

      return result.rows.map((row) => ({
        method: row.method as string,
        count: parseInt(row.count, 10),
        amount: centsToDollars(row.amount),
      }));
    } catch (error) {
      logger.error('Error getting payment mix:', error);
      throw new DatabaseError('Failed to get payment mix');
    }
  }

  async getReturnsTotals(range: ReportRange, filter?: RegisterFilter): Promise<ReturnsTotals> {
    try {
      const { clause, params: filterParams } = this.registerFilterSQL(
        filter,
        'register_id',
        'cashier_user_id',
        3,
        'original_order_id'
      );
      const result = await this.pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'completed') as return_count,
           COALESCE(SUM(total_cents) FILTER (WHERE status = 'completed'), 0) as refunded_cents,
           COUNT(*) FILTER (WHERE status IN ('pending', 'approved')) as pending_count,
           COALESCE(SUM(total_cents) FILTER (WHERE status IN ('pending', 'approved')), 0) as pending_amount_cents,
           COALESCE(SUM(CASE WHEN status = 'completed' THEN (SELECT COALESCE(SUM(ri.line_total_cents), 0) FROM return_items ri WHERE ri.return_id = returns.id AND ri.product_id = '${DONATION_LINE_ID}') ELSE 0 END), 0) as donation_refunded_cents
         FROM returns
         WHERE created_at >= to_timestamp($1 / 1000.0)
           AND created_at <= to_timestamp($2 / 1000.0)${zoneRangeSql(range, 'created_at', 'register_id', postgresTs)}${clause}`,
        [...paddedBounds(range), ...filterParams]
      );

      const row = result.rows[0];
      return {
        returnCount: parseInt(row.return_count, 10),
        refunded: centsToDollars(row.refunded_cents),
        pendingCount: parseInt(row.pending_count, 10),
        pendingAmount: centsToDollars(row.pending_amount_cents),
        donationRefunded: centsToDollars(row.donation_refunded_cents),
      };
    } catch (error) {
      logger.error('Error getting returns totals:', error);
      throw new DatabaseError('Failed to get returns totals');
    }
  }

  async getReturnsByReason(
    range: ReportRange,
    filter?: RegisterFilter
  ): Promise<ReturnsByReason[]> {
    try {
      const { clause, params: filterParams } = this.registerFilterSQL(
        filter,
        'register_id',
        'cashier_user_id',
        3
      );
      const result = await this.pool.query(
        `SELECT
           COALESCE(NULLIF(reason_code, ''), 'unspecified') as reason_code,
           COUNT(*) as return_count,
           COALESCE(SUM(total_cents), 0) as refunded_cents
         FROM returns
         WHERE status = 'completed'
           AND created_at >= to_timestamp($1 / 1000.0)
           AND created_at <= to_timestamp($2 / 1000.0)${zoneRangeSql(range, 'created_at', 'register_id', postgresTs)}${clause}
         GROUP BY 1
         ORDER BY refunded_cents DESC, reason_code`,
        [...paddedBounds(range), ...filterParams]
      );

      return result.rows.map((row) => ({
        reasonCode: row.reason_code as string,
        returnCount: parseInt(row.return_count, 10),
        refunded: centsToDollars(row.refunded_cents),
      }));
    } catch (error) {
      logger.error('Error getting returns by reason:', error);
      throw new DatabaseError('Failed to get returns by reason');
    }
  }

  /**
   * How many sales went through each till — the question this whole phase
   * exists to answer.
   *
   * `JOIN orders o ON o.register_id = r.id AND o.created_at BETWEEN ...` puts
   * the range predicate in the join condition rather than the WHERE clause.
   * With an INNER JOIN the two are equivalent, but writing it this way makes
   * it obvious this is *not* a LEFT JOIN: a register that sold nothing in
   * range does not appear, and nothing here filters on `r.status`, so a
   * retired or disabled register that DID trade in range appears exactly like
   * an active one.
   */
  async getSalesByRegister(
    range: ReportRange,
    filter?: RegisterFilter
  ): Promise<SalesByRegister[]> {
    try {
      const {
        clause: orderClause,
        params: orderParams,
        nextIndex,
      } = this.registerFilterSQL(filter, 'o.register_id', 'o.cashier_user_id', 3);
      const { clause: registerClause, params: registerParams } = this.registerFilterSQL(
        filter,
        'r.id',
        undefined,
        nextIndex
      );
      const result = await this.pool.query(
        `SELECT
           r.id as register_id,
           r.display_code as display_code,
           r.name as name,
           r.location_id as location_id,
           l.name as location_name,
           r.type as type,
           r.has_cash_drawer as has_cash_drawer,
           r.status as status,
           COUNT(o.id) as order_count,
           COALESCE(SUM(o.subtotal_cents - o.gift_card_sold_cents - o.donation_cents), 0) as gross,
           COALESCE(SUM(o.discount_total_cents), 0) as discounts,
           COALESCE(SUM(o.tax_total_cents), 0) as tax,
           COALESCE(SUM(o.total_cents - o.tip_cents - o.gift_card_sold_cents - o.donation_cents), 0) as net
         FROM registers r
         JOIN locations l ON l.id = r.location_id
         JOIN orders o ON o.register_id = r.id
           AND o.created_at >= to_timestamp($1 / 1000.0)
           AND o.created_at <= to_timestamp($2 / 1000.0)${zoneRangeSql(range, 'o.created_at', 'o.register_id', postgresTs)}${orderClause}
         WHERE 1=1${registerClause}
         GROUP BY r.id, r.display_code, r.name, r.location_id, l.name, r.type, r.has_cash_drawer, r.status
         ORDER BY l.name ASC, r.register_number ASC`,
        [...paddedBounds(range), ...orderParams, ...registerParams]
      );

      return result.rows.map((row) => ({
        registerId: row.register_id as string,
        displayCode: row.display_code as string,
        name: row.name as string,
        locationId: row.location_id as string,
        locationName: row.location_name as string,
        type: row.type as string,
        hasCashDrawer: Boolean(row.has_cash_drawer),
        status: row.status as string,
        orderCount: parseInt(row.order_count, 10),
        gross: centsToDollars(row.gross),
        discounts: centsToDollars(row.discounts),
        tax: centsToDollars(row.tax),
        net: centsToDollars(row.net),
      }));
    } catch (error) {
      logger.error('Error getting sales by register:', error);
      throw new DatabaseError('Failed to get sales by register');
    }
  }

  /**
   * Sales attributed to whoever rang them, not whoever is signed in now.
   *
   * Groups on `orders.cashier_user_id` as it was written at checkout —
   * `services/registerShifts.ts` sets it once, from the shift open at the
   * moment the sale completed, and it is never rewritten by a later shift on
   * the same register. Orders from before migration 016 carry no cashier at
   * all; those fall into the `'unknown'` bucket below rather than vanishing,
   * so this report's total still reconciles with the unfiltered range.
   * `::text` on the COALESCE is required — `cashier_user_id` is `UUID`, and
   * `'unknown'` is not a valid literal of that type.
   */
  async getSalesByCashier(range: ReportRange, filter?: RegisterFilter): Promise<SalesByCashier[]> {
    try {
      const { clause, params: filterParams } = this.registerFilterSQL(
        filter,
        'o.register_id',
        'o.cashier_user_id',
        3
      );
      const result = await this.pool.query(
        `SELECT
           COALESCE(o.cashier_user_id::text, 'unknown') as cashier_user_id,
           COALESCE(u.name, 'Unknown') as cashier_name,
           COUNT(*) as order_count,
           COALESCE(SUM(o.subtotal_cents - o.gift_card_sold_cents - o.donation_cents), 0) as gross,
           COALESCE(SUM(o.total_cents - o.tip_cents - o.gift_card_sold_cents - o.donation_cents), 0) as net
         FROM orders o
         LEFT JOIN users u ON u.id = o.cashier_user_id
         WHERE o.created_at >= to_timestamp($1 / 1000.0)
           AND o.created_at <= to_timestamp($2 / 1000.0)${zoneRangeSql(range, 'o.created_at', 'o.register_id', postgresTs)}${clause}
         GROUP BY COALESCE(o.cashier_user_id::text, 'unknown'), COALESCE(u.name, 'Unknown')
         ORDER BY net DESC`,
        [...paddedBounds(range), ...filterParams]
      );

      return result.rows.map((row) => ({
        cashierUserId: row.cashier_user_id as string,
        cashierName: row.cashier_name as string,
        orderCount: parseInt(row.order_count, 10),
        gross: centsToDollars(row.gross),
        net: centsToDollars(row.net),
      }));
    } catch (error) {
      logger.error('Error getting sales by cashier:', error);
      throw new DatabaseError('Failed to get sales by cashier');
    }
  }

  /**
   * Sales rolled up to the site. `registerCount` is `COUNT(DISTINCT
   * o.register_id)` — how many tills actually rang something in range, not
   * how many the location owns — matching `getSalesByRegister`'s "only
   * registers that traded" framing.
   *
   * No separate location-scoped clause: `registerCol: 'r.id'` below already
   * covers `locationIds` (translated to `r.id IN (SELECT id FROM registers
   * WHERE location_id = ANY(...))`), since `registerFilterSQL`'s `locationIds`
   * branch is always expressed as a subquery against `registers` regardless
   * of which register-identifying column it is applied to. Applying it again
   * against `l.id` directly would compare a location id to a set of register
   * ids — never equal, so it would silently zero out every result whenever
   * `registerIds` was the only filter in play. Found by the integration test
   * below.
   */
  async getSalesByLocation(range: ReportRange, filter?: RegisterFilter): Promise<SalesByLocation[]> {
    try {
      const {
        clause: orderClause,
        params: orderParams,
        nextIndex: afterOrder,
      } = this.registerFilterSQL(filter, 'o.register_id', 'o.cashier_user_id', 3);
      const { clause: registerClause, params: registerParams } = this.registerFilterSQL(
        filter,
        'r.id',
        undefined,
        afterOrder
      );
      const result = await this.pool.query(
        `SELECT
           l.id as location_id,
           l.name as location_name,
           COUNT(DISTINCT o.register_id) as register_count,
           COUNT(o.id) as order_count,
           COALESCE(SUM(o.total_cents - o.tip_cents - o.gift_card_sold_cents - o.donation_cents), 0) as net
         FROM locations l
         JOIN registers r ON r.location_id = l.id
         JOIN orders o ON o.register_id = r.id
           AND o.created_at >= to_timestamp($1 / 1000.0)
           AND o.created_at <= to_timestamp($2 / 1000.0)${zoneRangeSql(range, 'o.created_at', 'o.register_id', postgresTs)}${orderClause}
         WHERE 1=1${registerClause}
         GROUP BY l.id, l.name
         ORDER BY l.name ASC`,
        [...paddedBounds(range), ...orderParams, ...registerParams]
      );

      return result.rows.map((row) => ({
        locationId: row.location_id as string,
        locationName: row.location_name as string,
        registerCount: parseInt(row.register_count, 10),
        orderCount: parseInt(row.order_count, 10),
        net: centsToDollars(row.net),
      }));
    } catch (error) {
      logger.error('Error getting sales by location:', error);
      throw new DatabaseError('Failed to get sales by location');
    }
  }

  /**
   * Drawer reconciliation by register — the report that catches theft and
   * counting mistakes.
   *
   * Scoped to `status = 'closed'` sessions whose `closed_at` falls in range:
   * an open session's `variance` is NULL, and a session is only reportable
   * once it has one. `cashierUserIds` is deliberately not applied here —
   * `cash_drawer_sessions` carries `opened_by`/`closed_by`, not a
   * `cashier_user_id` in the shift-attribution sense `orders` uses, and
   * guessing which of the two "is" the cashier would silently hide sessions
   * rather than report on them.
   */
  async getDrawerVarianceByRegister(
    range: ReportRange,
    filter?: RegisterFilter
  ): Promise<DrawerVarianceByRegister[]> {
    try {
      const { clause, params: filterParams } = this.registerFilterSQL(
        filter,
        'r.id',
        undefined,
        3
      );
      const result = await this.pool.query(
        `SELECT
           r.id as register_id,
           r.display_code as display_code,
           r.name as name,
           COUNT(s.id) as session_count,
           COALESCE(SUM(s.variance_cents), 0) as total_variance_cents,
           COALESCE(MIN(s.variance_cents), 0) as worst_variance_cents,
           COUNT(*) FILTER (WHERE s.variance_cents < 0) as short_count
         FROM registers r
         JOIN cash_drawer_sessions s ON s.register_id = r.id
           AND s.status = 'closed'
           AND s.closed_at >= to_timestamp($1 / 1000.0)
           AND s.closed_at <= to_timestamp($2 / 1000.0)${zoneRangeSql(range, 's.closed_at', 's.register_id', postgresTs)}
         WHERE 1=1${clause}
         GROUP BY r.id, r.display_code, r.name
         ORDER BY total_variance_cents ASC`,
        [...paddedBounds(range), ...filterParams]
      );

      return result.rows.map((row) => ({
        registerId: row.register_id as string,
        displayCode: row.display_code as string,
        name: row.name as string,
        sessionCount: parseInt(row.session_count, 10),
        totalVariance: centsToDollars(row.total_variance_cents),
        worstVariance: centsToDollars(row.worst_variance_cents),
        shortCount: parseInt(row.short_count, 10),
      }));
    } catch (error) {
      logger.error('Error getting drawer variance by register:', error);
      throw new DatabaseError('Failed to get drawer variance by register');
    }
  }

  /**
   * `register_overrides` rows with `action = 'no_sale'` — a drawer opened
   * with nothing rung up, and the single best theft signal a POS can report
   * on. `cashierUserIds` is matched against `requested_by_user_id`: that is
   * the person who was standing at the till asking for the drawer to open,
   * where `approver_user_id` is the supervisor who authorised it.
   */
  async getNoSaleCounts(range: ReportRange, filter?: RegisterFilter): Promise<NoSaleCount[]> {
    try {
      const {
        clause: overrideClause,
        params: overrideParams,
        nextIndex,
      } = this.registerFilterSQL(filter, 'o.register_id', 'o.requested_by_user_id', 3);
      const { clause: registerClause, params: registerParams } = this.registerFilterSQL(
        filter,
        'r.id',
        undefined,
        nextIndex
      );
      const result = await this.pool.query(
        `SELECT
           r.id as register_id,
           r.display_code as display_code,
           r.name as name,
           COUNT(o.id) as no_sale_count
         FROM registers r
         JOIN register_overrides o ON o.register_id = r.id
           AND o.action = 'no_sale'
           AND o.created_at >= to_timestamp($1 / 1000.0)
           AND o.created_at <= to_timestamp($2 / 1000.0)${zoneRangeSql(range, 'o.created_at', 'o.register_id', postgresTs)}${overrideClause}
         WHERE 1=1${registerClause}
         GROUP BY r.id, r.display_code, r.name
         ORDER BY no_sale_count DESC`,
        [...paddedBounds(range), ...overrideParams, ...registerParams]
      );

      return result.rows.map((row) => ({
        registerId: row.register_id as string,
        displayCode: row.display_code as string,
        name: row.name as string,
        noSaleCount: parseInt(row.no_sale_count, 10),
      }));
    } catch (error) {
      logger.error('Error getting no-sale counts:', error);
      throw new DatabaseError('Failed to get no-sale counts');
    }
  }

  /**
   * One register's trading by hour of its **location's local day** — see
   * `timezoneBucketing.ts` for why the bucketing itself happens in
   * TypeScript rather than SQL. This method's job is only to fetch the raw
   * `(createdAt, total)` rows and the register's location timezone; the
   * shared helper does the rest, identically on both adapters.
   *
   * `created_at` is fetched as `EXTRACT(EPOCH FROM created_at) * 1000`,
   * **not** as the raw `TIMESTAMP` read into `new Date(string).getTime()`
   * the way other mappers in this file do. `orders.created_at` is `TIMESTAMP
   * WITHOUT TIME ZONE`, and node-postgres's default parser for that type
   * constructs the `Date` by reading the stored wall-clock digits as the
   * **Node process's own local timezone**, not UTC. Every other place in
   * this codebase that does `new Date(row.x).getTime()` happens to be
   * correct only because the process it runs in is set to UTC; this method
   * builds instants from those digits directly and then re-interprets them
   * in an *arbitrary* location timezone, so a wrong local offset here would
   * silently corrupt every hour it buckets. `EXTRACT(EPOCH FROM ...)`
   * computes the offset from Unix epoch treating the stored value as UTC —
   * the same convention `to_timestamp($n / 1000.0)` uses to write it —
   * making the round trip exact regardless of the server process's own
   * timezone. Caught by the integration test below failing under a non-UTC
   * `TZ`.
   */
  async getRegisterHourly(range: ReportRange, registerId: string): Promise<RegisterHourly[]> {
    try {
      const locationResult = await this.pool.query(
        `SELECT l.timezone as timezone
         FROM registers r
         JOIN locations l ON l.id = r.location_id
         WHERE r.id = $1`,
        [registerId]
      );
      // NULL location zone inherits the store zone; the range's days are counted in that zone.
      const locationZone = (locationResult.rows[0]?.timezone as string | null | undefined) ?? null;
      const storeZone = ((await this.getSettings()) as { timezone?: string } | null)?.timezone;
      const timezone = effectiveZone(locationZone, storeZone);
      const bounds = boundsForZone(range, timezone);

      const ordersResult = await this.pool.query(
        `SELECT EXTRACT(EPOCH FROM created_at) * 1000 as created_at_ms, total_cents
         FROM orders
         WHERE register_id = $1
           AND created_at >= to_timestamp($2 / 1000.0)
           AND created_at <= to_timestamp($3 / 1000.0)`,
        [registerId, bounds.from, bounds.to]
      );

      return bucketOrdersByLocalHour(
        ordersResult.rows.map((row) => ({
          createdAt: Math.round(parseFloat(row.created_at_ms)),
          total: centsToDollars(row.total_cents),
        })),
        timezone
      );
    } catch (error) {
      logger.error('Error getting register hourly report:', error);
      throw new DatabaseError('Failed to get register hourly report');
    }
  }

  // ===== Terminal Transaction Operations =====
  /**
   * Record what we are about to charge, before charging it.
   *
   * Written outside any transaction and on purpose: this row's whole job is to
   * survive whatever happens next, including the request that created it dying
   * mid-authorisation. A row rolled back with its own failure would tell us
   * nothing about a card that was charged anyway.
   */
  async createPaymentAttempt(data: PaymentAttemptCreate): Promise<PaymentAttempt> {
    try {
      const result = await this.pool.query(
        `INSERT INTO payment_attempts
           (register_id, cashier_user_id, shift_id,
            amount_cents, currency, provider, cart_snapshot, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
         RETURNING *`,
        [
          data.registerId ?? null,
          data.cashierUserId ?? null,
          data.shiftId ?? null,
          data.amountCents,
          data.currency,
          data.provider,
          data.cartSnapshot === undefined ? null : JSON.stringify(data.cartSnapshot),
        ]
      );
      return mapPaymentAttempt(result.rows[0]);
    } catch (error) {
      logger.error('Error creating payment attempt:', error);
      throw new DatabaseError('Failed to record the payment attempt');
    }
  }

  async getPaymentAttemptById(id: string): Promise<PaymentAttempt | null> {
    try {
      const result = await this.pool.query('SELECT * FROM payment_attempts WHERE id = $1', [id]);
      return result.rows[0] ? mapPaymentAttempt(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error loading payment attempt:', error);
      throw new DatabaseError('Failed to load the payment attempt');
    }
  }

  /** Only the fields actually supplied, so a partial update cannot blank the rest. */
  async updatePaymentAttempt(id: string, patch: PaymentAttemptUpdate): Promise<PaymentAttempt | null> {
    const columns: Record<string, unknown> = {
      status: patch.status,
      charge_id: patch.chargeId,
      order_id: patch.orderId,
      failure_reason: patch.failureReason,
    };
    const present = Object.entries(columns).filter(([, value]) => value !== undefined);
    if (present.length === 0) return this.getPaymentAttemptById(id);

    try {
      const assignments = present.map(([column], index) => `${column} = $${index + 2}`);
      const result = await this.pool.query(
        `UPDATE payment_attempts
            SET ${assignments.join(', ')}, updated_at = NOW()
          WHERE id = $1
          RETURNING *`,
        [id, ...present.map(([, value]) => value)]
      );
      return result.rows[0] ? mapPaymentAttempt(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error updating payment attempt:', error);
      throw new DatabaseError('Failed to update the payment attempt');
    }
  }

  /**
   * Take ownership of an event, or report that someone already has.
   *
   * `ON CONFLICT DO NOTHING` makes the insert itself the deduplication check:
   * a redelivery arriving at the same moment as the original collides on the
   * primary key rather than both passing a separate read.
   */
  async claimWebhookEvent(event: {
    id: string;
    type: string;
    chargeId?: string;
  }): Promise<boolean> {
    try {
      const result = await this.pool.query(
        `INSERT INTO webhook_events (id, type, charge_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (org_id, id) DO NOTHING`,
        [event.id, event.type, event.chargeId ?? null]
      );
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      logger.error('Error claiming webhook event:', error);
      throw new DatabaseError('Failed to record the webhook event');
    }
  }

  async markWebhookEventHandled(id: string, handlerError?: string): Promise<void> {
    try {
      await this.pool.query(
        `UPDATE webhook_events SET handled_at = NOW(), handler_error = $2 WHERE id = $1 AND org_id = current_setting('app.org_id')::uuid`,
        [id, handlerError ?? null]
      );
    } catch (error) {
      logger.error('Error marking webhook event handled:', error);
    }
  }

  /** The oldest unsettled card attempt for a pickup order, or null; what stops a second charge. */
  async findOpenPickupAttempt(orderId: string): Promise<PaymentAttempt | null> {
    try {
      const result = await this.pool.query(
        `SELECT * FROM payment_attempts
         WHERE cart_snapshot->>'pickupOrderId' = $1 AND order_id IS NULL AND status IN ('pending', 'authorized')
         ORDER BY created_at ASC, id ASC LIMIT 1`,
        [orderId]
      );
      return result.rows[0] ? mapPaymentAttempt(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error finding open pickup attempt:', error);
      throw new DatabaseError('Failed to load the payment attempt');
    }
  }

  async getPaymentAttemptByChargeId(chargeId: string): Promise<PaymentAttempt | null> {
    try {
      const result = await this.pool.query(
        // Newest first: a charge id is unique in practice, but ordering makes
        // the result deterministic rather than relying on that.
        'SELECT * FROM payment_attempts WHERE charge_id = $1 ORDER BY created_at DESC LIMIT 1',
        [chargeId]
      );
      return result.rows[0] ? mapPaymentAttempt(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error loading payment attempt by charge:', error);
      throw new DatabaseError('Failed to load the payment attempt');
    }
  }

  /** A refund Stripe accepted and later reversed; see the refund.failed webhook. */
  async markRefundFailed(processorRefundId: string, failureReason: string | null): Promise<void> {
    try {
      await this.pool.query(
        `UPDATE refund_transactions
            SET status = 'failed', failure_reason = $2, completed_at = NULL
          WHERE processor_transaction_id = $1`,
        [processorRefundId, failureReason]
      );
    } catch (error) {
      logger.error('Error marking refund failed:', error);
    }
  }

  /**
   * Charges that took money and never became a sale.
   *
   * The question the payment_attempts table exists to answer. `authorized`
   * means the processor approved it and no order followed; `pending` past the
   * grace period means a charge was started and we never learned how it ended,
   * which needs checking against the processor rather than assuming either way.
   *
   * The grace period keeps sales that are merely *in progress* out of the list —
   * a cashier mid-transaction is not an incident.
   */
  async listUnreconciledAttempts(options: {
    olderThanMs?: number;
    limit?: number;
  } = {}): Promise<PaymentAttempt[]> {
    try {
      // Cut off in SQL: created_at has microseconds, so a JS-ms cutoff can miss a row from the same ms.
      const result = await this.pool.query(
        `SELECT * FROM payment_attempts
          WHERE order_id IS NULL
            AND status IN ('authorized', 'pending')
            AND created_at <= NOW() - $1 * INTERVAL '1 millisecond'
          ORDER BY created_at ASC
          LIMIT $2`,
        [options.olderThanMs ?? 0, options.limit ?? 200]
      );
      return asRows(result.rows).map(mapPaymentAttempt);
    } catch (error) {
      logger.error('Error listing unreconciled attempts:', error);
      throw new DatabaseError('Failed to load unreconciled payments');
    }
  }

  async createTerminalTransaction(data: TerminalTransactionCreate): Promise<{ id: string }> {
    try {
      const result = await this.pool.query(
        `INSERT INTO terminal_transactions
           (created_at, amount, currency, provider, charge_id, status, reader_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [
          data.startedAt,
          data.amount,
          data.currency,
          data.provider,
          data.chargeId,
          data.status,
          data.readerId ?? null,
        ]
      );
      return { id: result.rows[0].id };
    } catch (error) {
      logger.error('Error creating terminal transaction:', error);
      throw new DatabaseError('Failed to create terminal transaction');
    }
  }

  async updateTerminalTransactionByChargeId(
    chargeId: string,
    updates: TerminalTransactionUpdate
  ): Promise<void> {
    try {
      const fields: string[] = [];
      const values: unknown[] = [];
      let idx = 1;

      if (updates.status !== undefined) { fields.push(`status = $${idx++}`); values.push(updates.status); }
      if (updates.authCode !== undefined) { fields.push(`auth_code = $${idx++}`); values.push(updates.authCode); }
      if (updates.errorMessage !== undefined) { fields.push(`error_message = $${idx++}`); values.push(updates.errorMessage); }
      if (updates.orderId !== undefined) { fields.push(`order_id = $${idx++}`); values.push(updates.orderId); }
      if (updates.durationMs !== undefined) { fields.push(`duration_ms = $${idx++}`); values.push(updates.durationMs); }

      if (fields.length === 0) return;

      values.push(chargeId);
      await this.pool.query(
        `UPDATE terminal_transactions SET ${fields.join(', ')} WHERE charge_id = $${idx}`,
        values
      );
    } catch (error) {
      logger.error('Error updating terminal transaction:', error);
      throw new DatabaseError('Failed to update terminal transaction');
    }
  }

  // ===== Cash drawer sessions =====

  /** Scoped to one register: three tills can each have a session open at once. */
  async getOpenDrawerSession(registerId: string): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        `SELECT s.*, o.name AS opened_by_name,
                r.name AS register_name, r.display_code AS register_display_code
         FROM cash_drawer_sessions s
         LEFT JOIN users o ON s.opened_by = o.id
         LEFT JOIN registers r ON s.register_id = r.id
         WHERE s.status = 'open' AND s.register_id = $1
         LIMIT 1`,
        [registerId]
      );
      return result.rows[0] ? mapDrawerSessionRow(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error getting open drawer session:', error);
      throw new DatabaseError('Failed to get drawer session');
    }
  }

  /**
   * Open a drawer.
   *
   * Relies on the per-register partial unique index for exclusivity rather
   * than checking first: two cashiers opening at once on the same register
   * would both pass a prior read, and then neither would know which drawer a
   * sale belonged to. `registerId` is required at the type level (an object
   * parameter, not a positional string) so a caller cannot omit it and land a
   * NULL - NULLs are distinct from one another in a Postgres unique index, so
   * a NULL `register_id` would not be constrained by that index at all.
   */
  async openDrawerSession(input: {
    registerId: string;
    openingFloat: number;
    userId?: string;
  }): Promise<DbRow> {
    try {
      const result = await this.pool.query(
        `INSERT INTO cash_drawer_sessions (register_id, opened_by, opening_float_cents, status)
         VALUES ($1, $2, $3, 'open')
         RETURNING *`,
        [input.registerId, input.userId ?? null, toCents(input.openingFloat)]
      );
      return mapDrawerSessionRow(result.rows[0]);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ValidationError(`Register ${input.registerId} already has a drawer session open`);
      }
      logger.error('Error opening drawer session:', error);
      throw new DatabaseError('Failed to open drawer session');
    }
  }

  /**
   * Cash the drawer should hold: the float, plus cash taken in, less change
   * given out, for sales rung while this session was open.
   *
   * Only cash sales count - a card sale never touches the drawer. Sales with no
   * recorded tender fall back to their total, which is what a cash sale
   * contributed before `amount_tendered` existed.
   *
   * Joins on `orders.drawer_session_id` rather than a time window. A time
   * window (`o.created_at BETWEEN s.opened_at AND s.closed_at`) was correct
   * back when only one drawer could ever be open at a time, but migration 016
   * lets multiple registers each hold an open session concurrently - their
   * open windows overlap, so a time-window join would sum every register's
   * cash sales into every open session's expected cash, not just its own.
   * Direct attribution via `drawer_session_id` (backfilled by 016 for any
   * session that was open at migration time) is unambiguous regardless of
   * how many sessions are open simultaneously.
   */
  async getExpectedDrawerCash(sessionId: string): Promise<number> {
    try {
      const result = await this.pool.query(
        `SELECT
           s.opening_float_cents
             + COALESCE((SELECT SUM(COALESCE(o.amount_tendered_cents, o.total_cents) - COALESCE(o.change_given_cents, 0))
                         FROM orders o
                         WHERE o.drawer_session_id = s.id AND LOWER(o.payment_method) = 'cash'), 0)
             + COALESCE((SELECT SUM(p.amount_cents) FROM invoice_payments p
                         WHERE p.drawer_session_id = s.id AND p.method = 'cash'), 0)
             AS expected_cents
         FROM cash_drawer_sessions s
         WHERE s.id = $1`,
        [sessionId]
      );
      return result.rows[0] ? centsToDollars(result.rows[0].expected_cents) : 0;
    } catch (error) {
      logger.error('Error computing expected drawer cash:', error);
      throw new DatabaseError('Failed to compute expected cash');
    }
  }

  /** Donations taken on this session's sales, in dollars: shown as their own total; they stay inside expected cash like any sale. */
  async getDrawerDonations(sessionId: string): Promise<number> {
    try {
      const result = await this.pool.query(
        'SELECT COALESCE(SUM(donation_cents), 0) AS cents FROM orders WHERE drawer_session_id = $1',
        [sessionId]
      );
      return centsToDollars(result.rows[0].cents);
    } catch (error) {
      logger.error('Error computing drawer donations:', error);
      throw new DatabaseError('Failed to compute donations');
    }
  }

  async closeDrawerSession(
    sessionId: string,
    countedCash: number,
    expectedCash: number,
    userId?: string,
    notes?: string
  ): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        `UPDATE cash_drawer_sessions
         SET status = 'closed',
             closed_at = NOW(),
             closed_by = $2,
             counted_cash_cents = $3,
             expected_cash_cents = $4,
             -- Cast explicitly: Postgres cannot infer the type of two untyped
             -- parameters being subtracted, and fails with "operator is not
             -- unique: unknown - unknown".
             variance_cents = $3::bigint - $4::bigint,
             notes = $5
         WHERE id = $1 AND status = 'open'
         RETURNING *`,
        [sessionId, userId ?? null, toCents(countedCash), toCents(expectedCash), notes ?? null]
      );
      return result.rows[0] ? mapDrawerSessionRow(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error closing drawer session:', error);
      throw new DatabaseError('Failed to close drawer session');
    }
  }

  /** Unfiltered when `registerId` is omitted - the admin reconciliation view. */
  async getDrawerSessions(limit = 50, registerId?: string): Promise<DbRow[]> {
    try {
      const params: unknown[] = [];
      let whereClause = '';
      if (registerId) {
        params.push(registerId);
        whereClause = `WHERE s.register_id = $${params.length}`;
      }
      params.push(limit);

      const result = await this.pool.query(
        `SELECT s.*, o.name AS opened_by_name, c.name AS closed_by_name,
                r.name AS register_name, r.display_code AS register_display_code
         FROM cash_drawer_sessions s
         LEFT JOIN users o ON s.opened_by = o.id
         LEFT JOIN users c ON s.closed_by = c.id
         LEFT JOIN registers r ON s.register_id = r.id
         ${whereClause}
         ORDER BY s.opened_at DESC
         LIMIT $${params.length}`,
        params
      );
      return result.rows.map(mapDrawerSessionRow);
    } catch (error) {
      logger.error('Error listing drawer sessions:', error);
      throw new DatabaseError('Failed to list drawer sessions');
    }
  }

  // ===== Product variants =====

  /**
   * Add a variant to an existing product.
   *
   * There was no way to do this: `createProduct` takes nested variants, but
   * `updateProduct` takes none, so a product's options were fixed at creation.
   * CSV re-import could not update stock on anything already in the catalog,
   * which is the ordinary case for a shop restocking.
   */
  async createVariant(productId: string, variant: Record<string, unknown>): Promise<DbRow | null> {
    try {
      const product = await this.pool.query('SELECT id FROM products WHERE id = $1', [productId]);
      if (product.rows.length === 0) return null;

      const normalized = normalizeVariantOptions(variant);
      const result = await this.pool.query(
        `INSERT INTO product_variants
         (product_id, size, color, price_override_cents, price_delta_cents, sku, barcode, stock, enabled,
          low_stock_threshold)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [
          productId,
          normalized.size,
          normalized.color,
          toCentsOrNull(variant.priceOverride),
          toCentsOrNull(variant.priceDelta),
          variant.sku ?? null,
          variant.barcode ?? null,
          variant.stock ?? 0,
          variant.enabled !== false,
          variant.lowStockThreshold ?? null,
        ]
      );
      await writeVariantOptions(this.pool, productId, result.rows[0].id, normalized.options);
      return mapVariantRow(result.rows[0], await readVariantOptions(this.pool, result.rows[0].id));
    } catch (error) {
      logger.error('Error creating variant:', error);
      throw new DatabaseError('Failed to create variant');
    }
  }

  /**
   * Update a variant.
   *
   * COALESCE throughout, for the same reason as `updateProduct`: every field is
   * optional, and writing the parameters straight through would blank whatever
   * the caller did not mention. `enabled` is handled separately because it is a
   * boolean where `false` is a real value, not an absence.
   */
  async updateVariant(
    productId: string,
    variantId: string,
    variant: Record<string, unknown>
  ): Promise<DbRow | null> {
    try {
      const normalized = normalizeVariantOptions(variant);
      const result = await this.pool.query(
        `UPDATE product_variants
         SET size = COALESCE($3, size),
             color = COALESCE($4, color),
             price_override_cents = COALESCE($5, price_override_cents),
             price_delta_cents = COALESCE($6, price_delta_cents),
             sku = COALESCE($7, sku),
             barcode = COALESCE($8, barcode),
             stock = COALESCE($9, stock),
             enabled = COALESCE($10, enabled),
             -- Explicit null means "go back to the store default", which
             -- COALESCE alone cannot express: it reads every null as "not
             -- mentioned", so a threshold once set could never be cleared.
             low_stock_threshold = CASE
               WHEN $12::boolean THEN NULL
               ELSE COALESCE($11, low_stock_threshold)
             END
         WHERE id = $1 AND product_id = $2
         RETURNING *`,
        [
          variantId,
          productId,
          normalized.size,
          normalized.color,
          toCentsOrNull(variant.priceOverride),
          toCentsOrNull(variant.priceDelta),
          variant.sku ?? null,
          variant.barcode ?? null,
          variant.stock ?? null,
          variant.enabled ?? null,
          variant.lowStockThreshold ?? null,
          'lowStockThreshold' in variant && variant.lowStockThreshold === null,
        ]
      );
      if (!result.rows[0]) return null;
      await writeVariantOptions(this.pool, productId, variantId, normalized.options);
      return mapVariantRow(result.rows[0], await readVariantOptions(this.pool, variantId));
    } catch (error) {
      logger.error('Error updating variant:', error);
      throw new DatabaseError('Failed to update variant');
    }
  }

  // ===== Categories =====
  //
  // `products.category` holds the category *name*, not a foreign key. That is
  // how the schema already was, and converting it would mean backfilling every
  // product whose category was typed rather than picked, plus rewriting the
  // catalog filter, the CSV import, and the exports. The cost is that the two
  // have to be kept in step by hand — which is what `renameCategory` is for.

  async getAllCategories(): Promise<DbRow[]> {
    try {
      // The product count comes back with the row because every caller wants it:
      // the admin list shows it, and delete needs it to explain a refusal.
      const result = await this.pool.query(
        `SELECT c.id, c.name, c.icon, COUNT(p.id)::int AS product_count
         FROM categories c
         LEFT JOIN products p ON p.category = c.name
         GROUP BY c.id, c.name, c.icon
         ORDER BY c.name ASC`
      );
      return result.rows.map((row) => ({
        id: row.id,
        name: row.name,
        icon: row.icon,
        productCount: row.product_count,
      }));
    } catch (error) {
      logger.error('Error getting categories:', error);
      throw new DatabaseError('Failed to get categories');
    }
  }

  /**
   * Category names that products use but no category row defines.
   *
   * `products.category` is free text historically, so a typo or an import could
   * put a product in a category the manager cannot see — and therefore cannot
   * rename, merge, or clean up. Surfacing them is what makes "products
   * reference valid categories" something a shop can actually act on.
   */
  async getUnmanagedCategories(): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT p.category AS name, COUNT(*)::int AS product_count
         FROM products p
         LEFT JOIN categories c ON c.name = p.category
         WHERE c.id IS NULL AND p.category IS NOT NULL AND p.category <> ''
         GROUP BY p.category
         ORDER BY p.category ASC`
      );
      return result.rows.map((row) => ({ name: row.name, productCount: row.product_count }));
    } catch (error) {
      logger.error('Error getting unmanaged categories:', error);
      throw new DatabaseError('Failed to get categories');
    }
  }

  /** Null when the name is already taken, which the route turns into a 409. */
  async createCategory(name: string, icon: string | null): Promise<DbRow | null> {
    try {
      // Case-insensitive: "drinks" alongside "Drinks" is a typo, not two
      // categories, and the products under each would never appear together.
      const clash = await this.pool.query('SELECT id FROM categories WHERE LOWER(name) = LOWER($1)', [
        name,
      ]);
      if (clash.rows.length > 0) return null;

      const result = await this.pool.query(
        'INSERT INTO categories (name, icon) VALUES ($1, $2) RETURNING id, name, icon',
        [name, icon]
      );
      return { ...result.rows[0], productCount: 0 };
    } catch (error) {
      logger.error('Error creating category:', error);
      throw new DatabaseError('Failed to create category');
    }
  }

  /**
   * Rename a category, carrying its products with it.
   *
   * Because `products.category` stores the name, renaming the row alone would
   * leave every product pointing at a category that no longer exists — they
   * would vanish from the category filter while still claiming to be in it. The
   * two writes are one transaction so a failure cannot leave that state behind.
   */
  async renameCategory(
    id: string,
    name: string,
    icon: string | null | undefined
  ): Promise<DbRow | null | 'duplicate'> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await client.query('SELECT name FROM categories WHERE id = $1', [id]);
      if (existing.rows.length === 0) {
        await client.query('ROLLBACK');
        return null;
      }

      const clash = await client.query(
        'SELECT id FROM categories WHERE LOWER(name) = LOWER($1) AND id <> $2',
        [name, id]
      );
      if (clash.rows.length > 0) {
        await client.query('ROLLBACK');
        return 'duplicate';
      }

      const previousName = existing.rows[0].name;
      const result = await client.query(
        'UPDATE categories SET name = $2, icon = COALESCE($3, icon) WHERE id = $1 RETURNING id, name, icon',
        [id, name, icon ?? null]
      );

      const moved = await client.query("UPDATE products SET category = $1 WHERE category = $2 AND org_id = current_setting('app.org_id')::uuid", [
        name,
        previousName,
      ]);

      await client.query('COMMIT');
      return { ...result.rows[0], productCount: moved.rowCount ?? 0 };
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error renaming category:', error);
      throw new DatabaseError('Failed to rename category');
    } finally {
      client.release();
    }
  }

  /**
   * Delete a category, optionally moving its products somewhere else first.
   *
   * Without `reassignTo` an in-use category is refused rather than deleted:
   * `products.category` is NOT NULL, so the products would be left naming a
   * category that no longer exists and would disappear from the filter.
   */
  async deleteCategory(
    id: string,
    reassignTo?: string
  ): Promise<'deleted' | 'not_found' | { inUse: number } | 'bad_target'> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await client.query('SELECT name FROM categories WHERE id = $1', [id]);
      if (existing.rows.length === 0) {
        await client.query('ROLLBACK');
        return 'not_found';
      }
      const name = existing.rows[0].name;

      const inUse = await client.query(
        'SELECT COUNT(*)::int AS count FROM products WHERE category = $1',
        [name]
      );
      const count = inUse.rows[0].count;

      if (count > 0) {
        if (!reassignTo) {
          await client.query('ROLLBACK');
          return { inUse: count };
        }

        // The destination has to be a real category, or reassignment would
        // strand the products just as thoroughly as deleting outright.
        const target = await client.query(
          'SELECT name FROM categories WHERE LOWER(name) = LOWER($1) AND id <> $2',
          [reassignTo, id]
        );
        if (target.rows.length === 0) {
          await client.query('ROLLBACK');
          return 'bad_target';
        }

        await client.query("UPDATE products SET category = $1 WHERE category = $2 AND org_id = current_setting('app.org_id')::uuid", [
          target.rows[0].name,
          name,
        ]);
      }

      await client.query('DELETE FROM categories WHERE id = $1', [id]);
      await client.query('COMMIT');
      return 'deleted';
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error deleting category:', error);
      throw new DatabaseError('Failed to delete category');
    } finally {
      client.release();
    }
  }

  /**
   * Variants at or below their low-stock threshold.
   *
   * The threshold is per-variant, falling back to the store default, because a
   * shop can be out of Large while Small is fine — and because what counts as
   * low differs by item: two wedding cakes is a lot, two rolls of receipt paper
   * is nearly none.
   *
   * Disabled variants are excluded. They are not for sale, so they cannot run
   * out, and including them would bury the real shortages under discontinued
   * ones.
   *
   * Ordered by how far under the threshold each one is, so the most urgent
   * comes first rather than whatever happens to sort first alphabetically.
   */
  async getLowStockVariants(defaultThreshold: number): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT v.*, p.id AS product_id, p.name AS product_name, p.category
         FROM product_variants v
         JOIN products p ON p.id = v.product_id
         WHERE v.enabled = true
           AND v.stock <= COALESCE(v.low_stock_threshold, $1)
         ORDER BY v.stock - COALESCE(v.low_stock_threshold, $1) ASC, p.name ASC`,
        [defaultThreshold]
      );

      return result.rows.map((row) => ({
        ...mapVariantRow(row),
        productId: row.product_id,
        productName: row.product_name,
        category: row.category,
        threshold: row.low_stock_threshold ?? defaultThreshold,
      }));
    } catch (error) {
      logger.error('Error loading low stock variants:', error);
      throw new DatabaseError('Failed to load low stock');
    }
  }

  /**
   * Remove a variant.
   *
   * Refuses the last one: a product with no variants cannot be sold, and the
   * catalog has no separate notion of "unsellable". Disable it instead.
   */
  async deleteVariant(productId: string, variantId: string): Promise<'deleted' | 'not_found' | 'last'> {
    try {
      const remaining = await this.pool.query(
        'SELECT COUNT(*)::int AS count FROM product_variants WHERE product_id = $1',
        [productId]
      );
      if (remaining.rows[0].count <= 1) {
        const exists = await this.pool.query(
          'SELECT id FROM product_variants WHERE id = $1 AND product_id = $2',
          [variantId, productId]
        );
        return exists.rows.length > 0 ? 'last' : 'not_found';
      }

      const result = await this.pool.query(
        'DELETE FROM product_variants WHERE id = $1 AND product_id = $2',
        [variantId, productId]
      );
      return (result.rowCount ?? 0) > 0 ? 'deleted' : 'not_found';
    } catch (error) {
      logger.error('Error deleting variant:', error);
      throw new DatabaseError('Failed to delete variant');
    }
  }

  // Location Operations

  /** Active locations first, then alphabetical. Each row carries a count of its non-retired registers. */
  async getLocations(orgId: string): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT l.*,
                (SELECT COUNT(*) FROM registers r
                 WHERE r.location_id = l.id AND r.status <> 'retired') AS register_count,
                  EXISTS (SELECT 1 FROM orders o JOIN registers rr ON rr.id = o.register_id WHERE rr.location_id = l.id) AS has_sales
         FROM locations l
         WHERE l.org_id = $1
         ORDER BY CASE WHEN l.status = 'active' THEN 0 ELSE 1 END, l.name ASC`,
        [orgId]
      );
      return result.rows.map((row) => ({ ...mapLocation(row), registerCount: Number(row.register_count), hasSales: Boolean(row.has_sales) }));
    } catch (error) {
      logger.error('Error getting locations:', error);
      throw new DatabaseError('Failed to get locations');
    }
  }

  /** The distinct zones locations have set themselves; a location with none inherits the store's. */
  async listLocationTimezones(): Promise<string[]> {
    try {
      const result = await this.pool.query('SELECT DISTINCT timezone FROM locations WHERE timezone IS NOT NULL');
      return result.rows.map((row) => String(row.timezone));
    } catch (error) {
      logger.error('Error listing location time zones:', error);
      throw new DatabaseError('Failed to list location time zones');
    }
  }

  async getLocationById(id: string): Promise<DbRow | null> {
    try {
      const result = await this.pool.query('SELECT * FROM locations WHERE id = $1', [id]);
      return result.rows.length > 0 ? mapLocation(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error getting location by id:', error);
      throw new DatabaseError('Failed to get location');
    }
  }

  async createLocation(payload: Record<string, unknown>): Promise<DbRow | 'duplicate_slug'> {
    try {
      const orgId = String(payload.org_id);
      const slug = String(payload.slug);

      const clash = await this.pool.query(
        'SELECT id FROM locations WHERE org_id = $1 AND slug = $2',
        [orgId, slug]
      );
      if (clash.rows.length > 0) return 'duplicate_slug';

      const result = await this.pool.query(
        `INSERT INTO locations (org_id, name, slug, address, city, state, zip, timezone, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [
          orgId,
          String(payload.name),
          slug,
          (payload.address as string | undefined) ?? null,
          (payload.city as string | undefined) ?? null,
          (payload.state as string | undefined) ?? null,
          (payload.zip as string | undefined) ?? null,
          (payload.timezone as string | null | undefined) ?? null,
          (payload.status as string | undefined) ?? 'active',
        ]
      );
      return mapLocation(result.rows[0]);
    } catch (error) {
      logger.error('Error creating location:', error);
      throw new DatabaseError('Failed to create location');
    }
  }

  /**
   * Partial update, built as a dynamic SET clause rather than COALESCE.
   *
   * COALESCE($n, column) cannot tell "the caller sent null to clear this
   * field" apart from "the caller didn't send this field at all" — both
   * arrive as a bound NULL. That collapses the two into one behavior (keep
   * the existing value), which makes it impossible to ever clear a
   * nullable column such as `address`. So presence is checked with
   * `hasOwnProperty` before a column is included in the update at all;
   * only then does `?? null` decide whether an explicit null clears it.
   *
   * `name`, `slug`, `timezone` and `status` are NOT NULL, so an explicit
   * null for one of those is refused (the assignment is skipped) rather
   * than attempted — this is not full input validation, just the adapter
   * declining to write something the schema forbids.
   */
  async updateLocation(
    id: string,
    payload: Record<string, unknown>
  ): Promise<DbRow | null | 'duplicate_slug'> {
    try {
      const existing = await this.pool.query('SELECT * FROM locations WHERE id = $1', [id]);
      if (existing.rows.length === 0) return null;
      const current = existing.rows[0];

      const has = (key: string) => Object.prototype.hasOwnProperty.call(payload, key);

      if (has('slug') && payload.slug != null) {
        const slug = payload.slug as string;
        if (slug !== current.slug) {
          const clash = await this.pool.query(
            'SELECT id FROM locations WHERE org_id = $1 AND slug = $2 AND id <> $3',
            [current.org_id, slug, id]
          );
          if (clash.rows.length > 0) return 'duplicate_slug';
        }
      }

      const sets: string[] = [];
      const values: unknown[] = [];
      const assign = (column: string, value: unknown) => {
        sets.push(`${column} = $${values.length + 1}`);
        values.push(value);
      };

      // NOT NULL columns: skip rather than write an explicit null.
      if (has('name') && payload.name != null) assign('name', payload.name);
      if (has('slug') && payload.slug != null) assign('slug', payload.slug);
      // NULL timezone means "same as the store".
      if (has('timezone')) assign('timezone', payload.timezone ?? null);
      if (has('status') && payload.status != null) assign('status', payload.status);

      // Nullable columns: an explicit null clears them.
      if (has('address')) assign('address', payload.address ?? null);
      if (has('city')) assign('city', payload.city ?? null);
      if (has('state')) assign('state', payload.state ?? null);
      if (has('zip')) assign('zip', payload.zip ?? null);

      if (sets.length === 0) {
        return mapLocation(current);
      }

      sets.push('updated_at = CURRENT_TIMESTAMP');
      values.push(id);
      const idPlaceholder = `$${values.length}`;

      const result = await this.pool.query(
        `UPDATE locations SET ${sets.join(', ')} WHERE id = ${idPlaceholder} RETURNING *`,
        values
      );
      return mapLocation(result.rows[0]);
    } catch (error) {
      logger.error('Error updating location:', error);
      throw new DatabaseError('Failed to update location');
    }
  }

  // Register Operations

  async getRegisters(filter: {
    orgId: string;
    locationId?: string;
    status?: string;
  }): Promise<DbRow[]> {
    try {
      let query = `
        SELECT r.*, l.name AS location_name
        FROM registers r
        JOIN locations l ON l.id = r.location_id
        WHERE r.org_id = $1
      `;
      const params: unknown[] = [filter.orgId];
      let paramIndex = 2;

      if (filter.locationId) {
        query += ` AND r.location_id = $${paramIndex++}`;
        params.push(filter.locationId);
      }
      if (filter.status) {
        query += ` AND r.status = $${paramIndex++}`;
        params.push(filter.status);
      }

      query += ' ORDER BY l.name ASC, r.register_number ASC';

      const result = await this.pool.query(query, params);
      return result.rows.map((row) => ({ ...mapRegister(row), locationName: row.location_name }));
    } catch (error) {
      logger.error('Error getting registers:', error);
      throw new DatabaseError('Failed to get registers');
    }
  }

  async getRegisterById(id: string): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        `SELECT r.*, l.name AS location_name
         FROM registers r
         JOIN locations l ON l.id = r.location_id
         WHERE r.id = $1`,
        [id]
      );
      if (result.rows.length === 0) return null;
      return { ...mapRegister(result.rows[0]), locationName: result.rows[0].location_name };
    } catch (error) {
      logger.error('Error getting register by id:', error);
      throw new DatabaseError('Failed to get register');
    }
  }

  /**
   * `bad_location` covers both "no such location" and "location belongs to
   * a different org": the composite FK on `registers(location_id, org_id)`
   * would reject the latter anyway, but checking first lets the caller
   * produce a useful message instead of a raw constraint violation.
   */
  async createRegister(
    payload: Record<string, unknown>
  ): Promise<DbRow | 'duplicate_number' | 'duplicate_code' | 'bad_location'> {
    try {
      const orgId = String(payload.org_id);
      const locationId = String(payload.location_id);
      const registerNumber = Number(payload.register_number);
      const displayCode = String(payload.display_code);

      const location = await this.pool.query('SELECT org_id FROM locations WHERE id = $1', [locationId]);
      if (location.rows.length === 0 || String(location.rows[0].org_id) !== orgId) {
        return 'bad_location';
      }

      const numberClash = await this.pool.query(
        'SELECT id FROM registers WHERE location_id = $1 AND register_number = $2',
        [locationId, registerNumber]
      );
      if (numberClash.rows.length > 0) return 'duplicate_number';

      const codeClash = await this.pool.query(
        'SELECT id FROM registers WHERE org_id = $1 AND display_code = $2',
        [orgId, displayCode]
      );
      if (codeClash.rows.length > 0) return 'duplicate_code';

      const result = await this.pool.query(
        `INSERT INTO registers
          (org_id, location_id, name, register_number, display_code, placement, type,
           has_cash_drawer, accepts_cash, can_refund, can_open_drawer_no_sale, require_sign_in,
           idle_lock_seconds, terminal_provider, terminal_device_id, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         RETURNING *`,
        [
          orgId,
          locationId,
          String(payload.name),
          registerNumber,
          displayCode,
          (payload.placement as string | undefined) ?? null,
          (payload.type as string | undefined) ?? 'fixed',
          payload.has_cash_drawer !== false,
          payload.accepts_cash !== false,
          payload.can_refund !== false,
          Boolean(payload.can_open_drawer_no_sale),
          Boolean(payload.require_sign_in),
          (payload.idle_lock_seconds as number | undefined) ?? 300,
          (payload.terminal_provider as string | undefined) ?? null,
          (payload.terminal_device_id as string | undefined) ?? null,
          (payload.status as string | undefined) ?? 'pending',
          (payload.created_by as string | undefined) ?? null,
        ]
      );
      return mapRegister(result.rows[0]);
    } catch (error) {
      logger.error('Error creating register:', error);
      throw new DatabaseError('Failed to create register');
    }
  }

  /**
   * Partial update, built as a dynamic SET clause rather than COALESCE —
   * see the comment on `updateLocation` for why. `terminal_provider` and
   * `terminal_device_id` are the case this exists for: unbinding a dead
   * card reader means sending `terminalProvider: null` and having it
   * actually clear, which COALESCE can never do.
   *
   * `org_id`, `location_id` and `register_number` are never read from the
   * payload here — changing any of them would move the register out from
   * under the composite FK and the per-location numbering the schema
   * enforces, so they are silently ignored rather than rejected.
   *
   * `name`, `display_code`, `type`, `status`, `idle_lock_seconds` and the
   * five capability flags are NOT NULL, so an explicit null for one of
   * those is refused (the assignment is skipped) rather than attempted.
   */
  async updateRegister(
    id: string,
    payload: Record<string, unknown>
  ): Promise<DbRow | null | 'duplicate_code'> {
    try {
      const existing = await this.pool.query('SELECT * FROM registers WHERE id = $1', [id]);
      if (existing.rows.length === 0) return null;
      const current = existing.rows[0];

      const has = (key: string) => Object.prototype.hasOwnProperty.call(payload, key);

      if (has('display_code') && payload.display_code != null) {
        const displayCode = payload.display_code as string;
        if (displayCode !== current.display_code) {
          const clash = await this.pool.query(
            'SELECT id FROM registers WHERE org_id = $1 AND display_code = $2 AND id <> $3',
            [current.org_id, displayCode, id]
          );
          if (clash.rows.length > 0) return 'duplicate_code';
        }
      }

      const sets: string[] = [];
      const values: unknown[] = [];
      const assign = (column: string, value: unknown) => {
        sets.push(`${column} = $${values.length + 1}`);
        values.push(value);
      };

      // NOT NULL columns: skip rather than write an explicit null.
      if (has('name') && payload.name != null) assign('name', payload.name);
      if (has('display_code') && payload.display_code != null) {
        assign('display_code', payload.display_code);
      }
      if (has('type') && payload.type != null) assign('type', payload.type);
      if (has('status') && payload.status != null) assign('status', payload.status);
      if (has('idle_lock_seconds') && payload.idle_lock_seconds != null) {
        assign('idle_lock_seconds', payload.idle_lock_seconds);
      }
      if (has('has_cash_drawer') && payload.has_cash_drawer != null) {
        assign('has_cash_drawer', Boolean(payload.has_cash_drawer));
      }
      if (has('accepts_cash') && payload.accepts_cash != null) {
        assign('accepts_cash', Boolean(payload.accepts_cash));
      }
      if (has('can_refund') && payload.can_refund != null) {
        assign('can_refund', Boolean(payload.can_refund));
      }
      if (has('allow_open_price') && payload.allow_open_price != null) {
        assign('allow_open_price', Boolean(payload.allow_open_price));
      }
      if (has('can_open_drawer_no_sale') && payload.can_open_drawer_no_sale != null) {
        assign('can_open_drawer_no_sale', Boolean(payload.can_open_drawer_no_sale));
      }
      if (has('require_sign_in') && payload.require_sign_in != null) {
        assign('require_sign_in', Boolean(payload.require_sign_in));
      }

      // Nullable columns: an explicit null clears them.
      if (has('placement')) assign('placement', payload.placement ?? null);
      if (has('default_campaign_id')) assign('default_campaign_id', payload.default_campaign_id ?? null);
      if (has('terminal_provider')) assign('terminal_provider', payload.terminal_provider ?? null);
      if (has('terminal_device_id')) {
        assign('terminal_device_id', payload.terminal_device_id ?? null);
      }

      if (sets.length === 0) {
        return mapRegister(current);
      }

      sets.push('updated_at = CURRENT_TIMESTAMP');
      values.push(id);
      const idPlaceholder = `$${values.length}`;

      const result = await this.pool.query(
        `UPDATE registers SET ${sets.join(', ')} WHERE id = ${idPlaceholder} RETURNING *`,
        values
      );
      return mapRegister(result.rows[0]);
    } catch (error) {
      logger.error('Error updating register:', error);
      throw new DatabaseError('Failed to update register');
    }
  }

  async setRegisterStatus(id: string, status: string): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        'UPDATE registers SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *',
        [status, id]
      );
      return result.rows.length > 0 ? mapRegister(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error setting register status:', error);
      throw new DatabaseError('Failed to set register status');
    }
  }

  /**
   * Registers that occupy a licence slot: `pending`, `active` and
   * `disabled`. `retired` is excluded on purpose — a retired register frees
   * its slot, while a disabled one does not, because the device is expected
   * back.
   */
  async countRegistersForCap(orgId: string): Promise<number> {
    try {
      const result = await this.pool.query(
        `SELECT COUNT(*)::int AS count FROM registers
         WHERE org_id = $1 AND status IN ('pending', 'active', 'disabled')`,
        [orgId]
      );
      return Number(result.rows[0].count);
    } catch (error) {
      logger.error('Error counting registers for cap:', error);
      throw new DatabaseError('Failed to count registers');
    }
  }

  /**
   * Every register number ever assigned at a location, including retired
   * ones: a retired register's number is never released for reuse, so the
   * next-number picker has to see it too.
   */
  async getUsedRegisterNumbers(locationId: string): Promise<number[]> {
    try {
      const result = await this.pool.query(
        'SELECT register_number FROM registers WHERE location_id = $1 ORDER BY register_number ASC',
        [locationId]
      );
      return result.rows.map((row) => Number(row.register_number));
    } catch (error) {
      logger.error('Error getting used register numbers:', error);
      throw new DatabaseError('Failed to get used register numbers');
    }
  }

  /**
   * The org-level register policy: how many registers it may enrol, and how
   * long a cashier's PIN must be. Lives on `organizations` — see migration
   * 015 — so this is a narrow projection of that row rather than a new table.
   */
  async getOrgPolicy(orgId: string): Promise<{ maxRegisters: number | null; pinLength: number } | null> {
    try {
      const result = await this.pool.query(
        'SELECT max_registers, pin_length FROM organizations WHERE id = $1',
        [orgId]
      );
      if (result.rows.length === 0) return null;

      const row = result.rows[0];
      return {
        maxRegisters: row.max_registers == null ? null : Number(row.max_registers),
        pinLength: Number(row.pin_length),
      };
    } catch (error) {
      logger.error('Error getting org policy:', error);
      throw new DatabaseError('Failed to get organization policy');
    }
  }

  /**
   * Above this, a drawer closing short (or over) needs a manager override —
   * migration 019. NULL disables the check entirely, which is also the
   * default: most orgs will never turn this on.
   *
   * A separate narrow getter rather than folding into `getOrgPolicy`: that
   * method's return type is a public contract several callers already
   * destructure by shape (`{ maxRegisters, pinLength }`), and widening it
   * would ripple through every one of them for a value only drawer-close
   * cares about.
   */
  async getOrganizationDrawerVarianceThreshold(orgId: string): Promise<number | null> {
    try {
      const result = await this.pool.query(
        'SELECT drawer_variance_threshold_cents FROM organizations WHERE id = $1',
        [orgId]
      );
      if (result.rows.length === 0) return null;

      return centsToDollarsOrNull(result.rows[0].drawer_variance_threshold_cents);
    } catch (error) {
      logger.error('Error getting organization drawer variance threshold:', error);
      throw new DatabaseError('Failed to get organization policy');
    }
  }

  // Register credentials (device enrolment — migration 017)

  /**
   * The register's outstanding, not-yet-redeemed pairing code, if it has
   * one — `token_hash IS NULL` is what distinguishes it from an enrolled
   * credential; see `idx_register_credentials_one_pairing_per_register`
   * (migration 017), which this query mirrors.
   */
  async getLiveUnredeemedPairingCredential(registerId: string): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        `SELECT * FROM register_credentials
         WHERE register_id = $1 AND revoked_at IS NULL AND token_hash IS NULL
         LIMIT 1`,
        [registerId]
      );
      return result.rows[0] ? mapRegisterCredential(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error getting live unredeemed pairing credential:', error);
      throw new DatabaseError('Failed to get register credential');
    }
  }

  /**
   * The register's currently enrolled device credential, if it has one —
   * `token_hash IS NOT NULL` mirrors `idx_register_credentials_one_enrolled_per_register`.
   */
  async getLiveEnrolledCredential(registerId: string): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        `SELECT * FROM register_credentials
         WHERE register_id = $1 AND revoked_at IS NULL AND token_hash IS NOT NULL
         LIMIT 1`,
        [registerId]
      );
      return result.rows[0] ? mapRegisterCredential(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error getting live enrolled credential:', error);
      throw new DatabaseError('Failed to get register credential');
    }
  }

  /**
   * Every live row for a register — up to two: an enrolled credential and
   * an outstanding pairing code can coexist (migration 017's two
   * independent partial unique indexes). Used by an explicit revoke, which
   * has to destroy everything live, not just one kind.
   */
  async getLiveRegisterCredentials(registerId: string): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM register_credentials WHERE register_id = $1 AND revoked_at IS NULL',
        [registerId]
      );
      return result.rows.map(mapRegisterCredential);
    } catch (error) {
      logger.error('Error getting live register credentials:', error);
      throw new DatabaseError('Failed to get register credentials');
    }
  }

  async createPairingCredential(payload: {
    registerId: string;
    pairingCodePrefix: string;
    pairingCodeHash: string;
    pairingExpiresAt: number;
    createdBy: string | null;
  }): Promise<DbRow> {
    try {
      const result = await this.pool.query(
        `INSERT INTO register_credentials
          (register_id, pairing_code_prefix, pairing_code_hash, pairing_expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [
          payload.registerId,
          payload.pairingCodePrefix,
          payload.pairingCodeHash,
          new Date(payload.pairingExpiresAt),
          payload.createdBy,
        ]
      );
      return mapRegisterCredential(result.rows[0]);
    } catch (error) {
      logger.error('Error creating pairing credential:', error);
      throw new DatabaseError('Failed to create pairing credential');
    }
  }

  /**
   * Every row sharing a 4-character pairing-code prefix, regardless of
   * revoked/redeemed/expired state — the service layer does the bcrypt
   * comparison and the state checks, so this is a bare lookup by prefix.
   */
  async getPairingCredentialsByPrefix(prefix: string): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM register_credentials WHERE pairing_code_prefix = $1',
        [prefix]
      );
      return result.rows.map(mapRegisterCredential);
    } catch (error) {
      logger.error('Error getting pairing credentials by prefix:', error);
      throw new DatabaseError('Failed to get pairing credentials');
    }
  }

  /**
   * Guarded on `enrolled_at IS NULL AND revoked_at IS NULL` so a race between
   * two redemption attempts for the same code can only ever mint one token —
   * the loser gets zero rows changed and reads back as a plain miss.
   */
  async redeemPairingCredential(
    id: string,
    payload: { tokenPrefix: string; tokenHash: string; enrolledAt: number }
  ): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        `UPDATE register_credentials
         SET token_prefix = $2, token_hash = $3, enrolled_at = $4
         WHERE id = $1 AND enrolled_at IS NULL AND revoked_at IS NULL
         RETURNING *`,
        [id, payload.tokenPrefix, payload.tokenHash, new Date(payload.enrolledAt)]
      );
      return result.rows[0] ? mapRegisterCredential(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error redeeming pairing credential:', error);
      throw new DatabaseError('Failed to redeem pairing credential');
    }
  }

  /** Every row sharing a device-token prefix, revoked or not — see the pairing-code equivalent above. */
  async getRegisterCredentialsByTokenPrefix(prefix: string): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM register_credentials WHERE token_prefix = $1',
        [prefix]
      );
      return result.rows.map(mapRegisterCredential);
    } catch (error) {
      logger.error('Error getting register credentials by token prefix:', error);
      throw new DatabaseError('Failed to get register credentials');
    }
  }

  /** Best-effort: a failure to stamp last-used must not fail the request it describes. */
  async touchRegisterCredentialLastUsed(id: string): Promise<void> {
    try {
      await this.pool.query('UPDATE register_credentials SET last_used_at = NOW() WHERE id = $1', [id]);
    } catch (error) {
      logger.error('Error touching register credential last used:', error);
    }
  }

  /** Guarded on `revoked_at IS NULL` so revoking twice is a no-op, not a second audit-worthy event. */
  async revokeRegisterCredentialById(
    id: string,
    payload: { revokedBy: string | null; reason: string | null }
  ): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        `UPDATE register_credentials
         SET revoked_at = NOW(), revoked_by = $2, revoke_reason = $3
         WHERE id = $1 AND revoked_at IS NULL
         RETURNING *`,
        [id, payload.revokedBy, payload.reason]
      );
      return result.rows[0] ? mapRegisterCredential(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error revoking register credential:', error);
      throw new DatabaseError('Failed to revoke register credential');
    }
  }

  /** A display's pairing code row; org comes from the register so a display can never sit in another org. */
  async createCustomerDisplay(payload: {
    registerId: string;
    isTouch: boolean;
    pairingCodePrefix: string;
    pairingCodeHash: string;
    pairingExpiresAt: number;
    createdBy: string | null;
  }): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        `INSERT INTO customer_displays
          (org_id, register_id, is_touch, pairing_code_prefix, pairing_code_hash, pairing_expires_at, created_by)
         SELECT org_id, id, $2, $3, $4, $5, $6 FROM registers WHERE id = $1
         RETURNING *`,
        [
          payload.registerId,
          payload.isTouch,
          payload.pairingCodePrefix,
          payload.pairingCodeHash,
          new Date(payload.pairingExpiresAt),
          payload.createdBy,
        ]
      );
      return result.rows[0] ? mapCustomerDisplay(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error creating customer display:', error);
      throw new DatabaseError('Failed to create customer display');
    }
  }

  async getCustomerDisplayById(id: string): Promise<DbRow | null> {
    try {
      const result = await this.pool.query('SELECT * FROM customer_displays WHERE id = $1', [id]);
      return result.rows[0] ? mapCustomerDisplay(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error getting customer display:', error);
      throw new DatabaseError('Failed to get customer display');
    }
  }

  /** Displays not yet revoked, newest first: paired ones and ones still waiting on a code. */
  async listCustomerDisplays(registerId: string): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM customer_displays WHERE register_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC',
        [registerId]
      );
      return result.rows.map(mapCustomerDisplay);
    } catch (error) {
      logger.error('Error listing customer displays:', error);
      throw new DatabaseError('Failed to list customer displays');
    }
  }

  async getCustomerDisplaysByPairingPrefix(prefix: string): Promise<DbRow[]> {
    try {
      const result = await this.pool.query('SELECT * FROM customer_displays WHERE pairing_code_prefix = $1', [prefix]);
      return result.rows.map(mapCustomerDisplay);
    } catch (error) {
      logger.error('Error getting customer displays by pairing prefix:', error);
      throw new DatabaseError('Failed to get customer displays');
    }
  }

  async getCustomerDisplaysByTokenPrefix(prefix: string): Promise<DbRow[]> {
    try {
      const result = await this.pool.query('SELECT * FROM customer_displays WHERE token_prefix = $1', [prefix]);
      return result.rows.map(mapCustomerDisplay);
    } catch (error) {
      logger.error('Error getting customer displays by token prefix:', error);
      throw new DatabaseError('Failed to get customer displays');
    }
  }

  /** Guarded so two redemptions of one code can mint only one token. */
  async redeemCustomerDisplay(
    id: string,
    payload: { tokenPrefix: string; tokenHash: string; enrolledAt: number }
  ): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        `UPDATE customer_displays SET token_prefix = $2, token_hash = $3, enrolled_at = $4
         WHERE id = $1 AND enrolled_at IS NULL AND revoked_at IS NULL
         RETURNING *`,
        [id, payload.tokenPrefix, payload.tokenHash, new Date(payload.enrolledAt)]
      );
      return result.rows[0] ? mapCustomerDisplay(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error redeeming customer display:', error);
      throw new DatabaseError('Failed to redeem customer display');
    }
  }

  async setCustomerDisplayTouch(id: string, isTouch: boolean): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        'UPDATE customer_displays SET is_touch = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING *',
        [id, isTouch]
      );
      return result.rows[0] ? mapCustomerDisplay(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error updating customer display:', error);
      throw new DatabaseError('Failed to update customer display');
    }
  }

  /** Guarded on `revoked_at IS NULL` so revoking twice is a no-op. */
  async revokeCustomerDisplay(id: string, revokedBy: string | null): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        'UPDATE customer_displays SET revoked_at = NOW(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING *',
        [id, revokedBy]
      );
      return result.rows[0] ? mapCustomerDisplay(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error revoking customer display:', error);
      throw new DatabaseError('Failed to revoke customer display');
    }
  }

  /** The sale a register's customer display is showing, or null when none was ever reported. */
  async getDisplayState(registerId: string): Promise<DbRow | null> {
    try {
      const result = await this.pool.query('SELECT * FROM display_states WHERE register_id = $1', [registerId]);
      return result.rows[0] ? mapDisplayState(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error getting display state:', error);
      throw new DatabaseError('Failed to get display state');
    }
  }

  /**
   * The register reports its cart. Refused (false) when a newer report is already stored, so a slow
   * request cannot overwrite a later one; the display's tip pick survives while there is still a sale.
   * Org comes from the register, and an unknown register stores nothing.
   */
  async saveDisplayState(payload: {
    registerId: string;
    snapshot: object;
    baseCents: number;
    hasSale: boolean;
    updatedAt: number;
  }): Promise<boolean> {
    try {
      const result = await this.pool.query(
        `INSERT INTO display_states (register_id, org_id, snapshot, base_cents, updated_at)
         SELECT id, org_id, $2, $3, $5 FROM registers WHERE id = $1
         ON CONFLICT (register_id) DO UPDATE SET
           snapshot = EXCLUDED.snapshot,
           base_cents = EXCLUDED.base_cents,
           choice = CASE WHEN $4 THEN display_states.choice ELSE NULL END,
           version = display_states.version + 1,
           updated_at = EXCLUDED.updated_at
         WHERE display_states.updated_at <= EXCLUDED.updated_at`,
        [payload.registerId, JSON.stringify(payload.snapshot), payload.baseCents, payload.hasSale, payload.updatedAt]
      );
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      logger.error('Error saving display state:', error);
      throw new DatabaseError('Failed to save display state');
    }
  }

  /** Records the display's tip pick, only if the stored sale is still the version it was priced against. */
  async saveDisplayTipChoice(
    registerId: string,
    expectedVersion: number,
    payload: { snapshot: object; choice: object; updatedAt: number }
  ): Promise<boolean> {
    try {
      const result = await this.pool.query(
        `UPDATE display_states
         SET snapshot = $3, choice = $4, version = version + 1, updated_at = $5
         WHERE register_id = $1 AND version = $2`,
        [registerId, expectedVersion, JSON.stringify(payload.snapshot), JSON.stringify(payload.choice), payload.updatedAt]
      );
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      logger.error('Error saving display tip choice:', error);
      throw new DatabaseError('Failed to save display tip choice');
    }
  }

  /** Cheap by design — called on every device heartbeat, roughly once a minute per till. */
  async touchRegisterLastSeen(registerId: string): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        `UPDATE registers SET last_seen_at = NOW(), updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING *`,
        [registerId]
      );
      return result.rows[0] ? mapRegister(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error touching register last seen:', error);
      throw new DatabaseError('Failed to update register heartbeat');
    }
  }

  // PIN sign-in (register shifts — migration 018)

  /**
   * A single user by id, including the PIN columns — see `mapUserPin` for
   * why this is an internal-only shape. Used by `services/pins.ts` and
   * `services/registerShifts.ts`, never by a route directly.
   */
  async getUserById(id: string): Promise<DbRow | null> {
    try {
      const result = await this.pool.query('SELECT * FROM users WHERE id = $1', [id]);
      return result.rows[0] ? mapUserPin(result.rows[0]) : null;
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return null;
      logger.error('Error getting user by id:', error);
      throw new DatabaseError('Failed to get user');
    }
  }

  /**
   * Every active user in an org who has a PIN set. Used two ways: `setPin`
   * scans it to enforce org-wide PIN uniqueness (comparing a candidate PIN
   * against every hash here — O(n), fine at a few hundred users), and
   * `registerShifts.startShift` scans it to work out which employee just
   * typed their PIN at a till that has no username field, only a keypad.
   */
  async getActiveUsersWithPin(orgId: string): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT * FROM users
         WHERE status = 'active' AND pin_hash IS NOT NULL
           AND org_id = $1`,
        [orgId]
      );
      return result.rows.map(mapUserPin);
    } catch (error) {
      logger.error('Error getting active users with a PIN:', error);
      throw new DatabaseError('Failed to get users');
    }
  }

  /**
   * Every active, PIN-holding user in an org who may also approve a manager
   * override (`can_override` — migration 018). The narrower sibling of
   * {@link getActiveUsersWithPin}: `services/registerOverrides.ts` scans this
   * instead of the full PIN roster so that a cashier's PIN — real, but not an
   * approver's — is indistinguishable from a PIN that matches nobody at all.
   */
  async getActiveUsersWithOverridePermission(orgId: string): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        `SELECT * FROM users
         WHERE status = 'active' AND pin_hash IS NOT NULL AND can_override = true
           AND org_id = $1`,
        [orgId]
      );
      return result.rows.map(mapUserPin);
    } catch (error) {
      logger.error('Error getting active users with override permission:', error);
      throw new DatabaseError('Failed to get users');
    }
  }

  /**
   * Set (or replace) a user's PIN. Also clears any lockout: issuing a fresh
   * PIN is a deliberate reset, not something that should stay locked out on
   * the count run up against the old one.
   *
   * Returns a SAFE projection — no `pin_hash` — because unlike
   * `getUserById`/`getActiveUsersWithPin`, this return value is what a route
   * is expected to hand back in a response.
   */
  /**
   * Set or clear a user's PIN.
   *
   * A null `pinHash` clears it, which is how an admin revokes an employee's
   * ability to sign on to a till. Clearing also resets the lockout bookkeeping:
   * leaving a stale `pin_locked_until` behind would lock the *next* PIN issued
   * to that person before they had ever used it.
   */
  async setUserPin(
    userId: string,
    payload: { pinHash: string | null; pinSetAt: number | null }
  ): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        `UPDATE users
         SET pin_hash = $2, pin_set_at = $3, pin_failed_count = 0, pin_locked_until = NULL
         WHERE id = $1
         RETURNING id, email, name, status, pin_set_at`,
        // null clears the PIN; Date(null) would be epoch 0, which reads as a
        // PIN set in 1970 rather than as no PIN at all.
        [userId, payload.pinHash, payload.pinSetAt === null ? null : new Date(payload.pinSetAt)]
      );
      if (result.rows.length === 0) return null;

      const row = result.rows[0];
      return {
        id: String(row.id),
        email: row.email,
        name: row.name,
        status: row.status,
        pinSetAt: row.pin_set_at == null ? null : new Date(row.pin_set_at as string).getTime(),
      };
    } catch (error) {
      if (isInvalidTextRepresentation(error)) return null;
      logger.error('Error setting user PIN:', error);
      throw new DatabaseError('Failed to set PIN');
    }
  }

  /** Record a failed PIN attempt, and lock the account when the caller says the threshold was hit. */
  async recordPinFailure(
    userId: string,
    payload: { failedCount: number; lockedUntil: number | null }
  ): Promise<void> {
    try {
      await this.pool.query('UPDATE users SET pin_failed_count = $2, pin_locked_until = $3 WHERE id = $1', [
        userId,
        payload.failedCount,
        payload.lockedUntil == null ? null : new Date(payload.lockedUntil),
      ]);
    } catch (error) {
      logger.error('Error recording PIN failure:', error);
      throw new DatabaseError('Failed to record PIN failure');
    }
  }

  /** A successful verify resets the counter and clears any lock. */
  async resetPinFailures(userId: string): Promise<void> {
    try {
      await this.pool.query(
        'UPDATE users SET pin_failed_count = 0, pin_locked_until = NULL WHERE id = $1',
        [userId]
      );
    } catch (error) {
      logger.error('Error resetting PIN failures:', error);
      throw new DatabaseError('Failed to reset PIN failures');
    }
  }

  async recordPasswordFailure(
    userId: string,
    payload: { failedCount: number; lockedUntil: number | null }
  ): Promise<void> {
    try {
      await this.pool.query(
        'UPDATE users SET password_failed_count = $2, password_locked_until = $3 WHERE id = $1',
        [
          userId,
          payload.failedCount,
          payload.lockedUntil == null ? null : new Date(payload.lockedUntil),
        ]
      );
    } catch (error) {
      logger.error('Error recording password failure:', error);
      throw new DatabaseError('Failed to record password failure');
    }
  }

  /** A successful sign-in resets the counter and clears any lock. */
  async resetPasswordFailures(userId: string): Promise<void> {
    try {
      await this.pool.query(
        'UPDATE users SET password_failed_count = 0, password_locked_until = NULL WHERE id = $1',
        [userId]
      );
    } catch (error) {
      logger.error('Error resetting password failures:', error);
      throw new DatabaseError('Failed to reset password failures');
    }
  }

  // ===== Time clock (migration 051) =====

  private async readTimeEntries(q: Pick<PoolClient, 'query'>, where: string, params: unknown[], tail = ''): Promise<TimeEntry[]> {
    const rows = await q.query(
      `SELECT e.*, u.name AS user_name FROM time_entries e LEFT JOIN users u ON u.id = e.user_id
       WHERE ${where} ${tail}`,
      params
    );
    if (rows.rows.length === 0) return [];
    const breaks = await q.query('SELECT * FROM time_breaks WHERE entry_id = ANY($1::uuid[]) ORDER BY start_at', [
      rows.rows.map((r: DbRow) => r.id),
    ]);
    return entriesWithBreaks(rows.rows, breaks.rows);
  }

  /** Null when the user already has an open entry (the partial unique index refuses a second). */
  async clockInTimeEntry(input: NewTimeEntry): Promise<TimeEntry | null> {
    try {
      const inserted = await this.pool.query(
        `INSERT INTO time_entries (org_id, user_id, clock_in_at, register_shift_id, event_label, is_volunteer)
         VALUES ($1, $2, to_timestamp($3 / 1000.0), $4, $5, $6) RETURNING id`,
        [input.orgId, input.userId, input.nowMs, input.registerShiftId, input.eventLabel, input.isVolunteer]
      );
      return (await this.readTimeEntries(this.pool, 'e.id = $1', [inserted.rows[0].id]))[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23505') return null;
      logger.error('Error clocking in:', error);
      throw new DatabaseError('Failed to clock in');
    }
  }

  async getOpenTimeEntry(userId: string): Promise<TimeEntry | null> {
    try {
      return (await this.readTimeEntries(this.pool, 'e.user_id = $1 AND e.clock_out_at IS NULL', [userId]))[0] ?? null;
    } catch (error) {
      logger.error('Error getting open time entry:', error);
      throw new DatabaseError('Failed to get time entry');
    }
  }

  async getTimeEntry(id: string): Promise<TimeEntry | null> {
    try {
      return (await this.readTimeEntries(this.pool, 'e.id = $1', [id]))[0] ?? null;
    } catch (error) {
      logger.error('Error getting time entry:', error);
      throw new DatabaseError('Failed to get time entry');
    }
  }

  /** Closes any open break at the same instant. Null when the entry is not open. */
  async clockOutTimeEntry(entryId: string, nowMs: number): Promise<TimeEntry | null> {
    return this.inTransaction('clock out', async (client) => {
      const result = await client.query(
        'UPDATE time_entries SET clock_out_at = to_timestamp($2 / 1000.0) WHERE id = $1 AND clock_out_at IS NULL',
        [entryId, nowMs]
      );
      if (result.rowCount === 0) return null;
      await client.query('UPDATE time_breaks SET end_at = to_timestamp($2 / 1000.0) WHERE entry_id = $1 AND end_at IS NULL', [entryId, nowMs]);
      return (await this.readTimeEntries(client, 'e.id = $1', [entryId]))[0];
    });
  }

  /** Null when the entry is closed or a break is already running. */
  async startTimeBreak(entryId: string, orgId: string, nowMs: number): Promise<TimeEntry | null> {
    try {
      const open = await this.pool.query('SELECT 1 FROM time_entries WHERE id = $1 AND clock_out_at IS NULL', [entryId]);
      if (open.rows.length === 0) return null;
      await this.pool.query('INSERT INTO time_breaks (org_id, entry_id, start_at) VALUES ($1, $2, to_timestamp($3 / 1000.0))', [
        orgId,
        entryId,
        nowMs,
      ]);
      return (await this.readTimeEntries(this.pool, 'e.id = $1', [entryId]))[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23505') return null;
      logger.error('Error starting break:', error);
      throw new DatabaseError('Failed to start break');
    }
  }

  /** Null when no break is running. */
  async endTimeBreak(entryId: string, nowMs: number): Promise<TimeEntry | null> {
    try {
      const result = await this.pool.query(
        'UPDATE time_breaks SET end_at = to_timestamp($2 / 1000.0) WHERE entry_id = $1 AND end_at IS NULL',
        [entryId, nowMs]
      );
      if (result.rowCount === 0) return null;
      return (await this.readTimeEntries(this.pool, 'e.id = $1', [entryId]))[0];
    } catch (error) {
      logger.error('Error ending break:', error);
      throw new DatabaseError('Failed to end break');
    }
  }

  async listTimeEntries(filter: TimeEntryFilter): Promise<TimeEntry[]> {
    try {
      const params: unknown[] = [filter.orgId, filter.fromMs, filter.toMs];
      let where = 'e.org_id = $1 AND e.clock_in_at >= to_timestamp($2 / 1000.0) AND e.clock_in_at < to_timestamp($3 / 1000.0)';
      if (filter.userId) where += ` AND e.user_id = $${params.push(filter.userId)}`;
      return await this.readTimeEntries(this.pool, where, params, 'ORDER BY e.clock_in_at DESC');
    } catch (error) {
      logger.error('Error listing time entries:', error);
      throw new DatabaseError('Failed to list time entries');
    }
  }

  /** Other entries of this user that overlap [fromMs, toMs]; a null `toMs` means still open. */
  async countOverlappingTimeEntries(userId: string, fromMs: number, toMs: number | null, excludeId: string): Promise<number> {
    try {
      const r = await this.pool.query(
        `SELECT COUNT(*) AS n FROM time_entries
         WHERE user_id = $1 AND id <> $2
           AND ($4::float8 IS NULL OR clock_in_at < to_timestamp($4 / 1000.0))
           AND (clock_out_at IS NULL OR clock_out_at > to_timestamp($3 / 1000.0))`,
        [userId, excludeId, fromMs, toMs]
      );
      return Number(r.rows[0].n);
    } catch (error) {
      logger.error('Error counting overlapping time entries:', error);
      throw new DatabaseError('Failed to check time entries');
    }
  }

  /** Changes the punch times and records the edit in one transaction. Null when the entry is gone. */
  async editTimeEntry(input: TimeEntryEditInput): Promise<TimeEntry | null> {
    return this.inTransaction('edit time entry', async (client) => {
      const result = await client.query(
        'UPDATE time_entries SET clock_in_at = to_timestamp($2 / 1000.0), clock_out_at = to_timestamp($3 / 1000.0) WHERE id = $1',
        [input.entryId, input.clockInAt, input.clockOutAt]
      );
      if (result.rowCount === 0) return null;
      await client.query(
        `INSERT INTO time_entry_edits (org_id, entry_id, editor_id, supervisor_id, reason, before, after, created_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, to_timestamp($8 / 1000.0))`,
        [
          input.orgId, input.entryId, input.editorId, input.supervisorId, input.reason,
          JSON.stringify(input.before), JSON.stringify({ clockInAt: input.clockInAt, clockOutAt: input.clockOutAt }), input.nowMs,
        ]
      );
      return (await this.readTimeEntries(client, 'e.id = $1', [input.entryId]))[0];
    });
  }

  /**
   * Closes entries open since before `olderThanMs` at clock-in plus `maxMs`, flagged auto_closed, and
   * ends their open breaks at the same instant. `userId` limits it to one person.
   */
  async closeStaleTimeEntries(olderThanMs: number, maxMs: number, userId?: string): Promise<TimeEntry[]> {
    return this.inTransaction('close stale time entries', async (client) => {
      const params: unknown[] = [olderThanMs];
      let where = 'e.clock_out_at IS NULL AND e.clock_in_at < to_timestamp($1 / 1000.0)';
      if (userId) where += ` AND e.user_id = $${params.push(userId)}`;
      const stale = await this.readTimeEntries(client, where, params);
      const closed: TimeEntry[] = [];
      for (const entry of stale) {
        const closeAt = entry.clockInAt + maxMs;
        await client.query('UPDATE time_breaks SET end_at = to_timestamp($2 / 1000.0) WHERE entry_id = $1 AND end_at IS NULL', [entry.id, closeAt]);
        await client.query('UPDATE time_entries SET clock_out_at = to_timestamp($2 / 1000.0), auto_closed = TRUE WHERE id = $1', [entry.id, closeAt]);
        closed.push((await this.readTimeEntries(client, 'e.id = $1', [entry.id]))[0]);
      }
      return closed;
    });
  }

  // Register shifts (migration 018)

  /** The register's currently open shift, if it has one — see migration 018's partial unique index. */
  async getOpenShiftForRegister(registerId: string): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM register_shifts WHERE register_id = $1 AND ended_at IS NULL LIMIT 1',
        [registerId]
      );
      return result.rows[0] ? mapRegisterShift(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error getting open register shift:', error);
      throw new DatabaseError('Failed to get open shift');
    }
  }

  /**
   * One shift by id, open or closed.
   *
   * `getOpenShiftForRegister` answers "who is on this till"; session validation
   * asks the different question "is this specific shift still open", and must
   * see a closed row rather than null so it can tell "ended" from "never
   * existed".
   */
  async getRegisterShiftById(shiftId: string): Promise<DbRow | null> {
    try {
      const result = await this.pool.query('SELECT * FROM register_shifts WHERE id = $1', [shiftId]);
      return result.rows[0] ? mapRegisterShift(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error getting register shift by id:', error);
      throw new DatabaseError('Failed to get register shift');
    }
  }

  /**
   * Open a shift. Callers are expected to have already ended any prior open
   * shift on this register (`services/registerShifts.ts` does, marking it
   * `superseded`) — this does not check, and relies on migration 018's
   * partial unique index to reject a genuine race rather than silently
   * allowing two open shifts on one register.
   */
  async createRegisterShift(payload: {
    registerId: string;
    userId: string;
    /** See migration 020 and `mapRegisterShift` — recorded, never attributed. */
    emulatedUserId?: string;
  }): Promise<DbRow> {
    try {
      const result = await this.pool.query(
        `INSERT INTO register_shifts (register_id, user_id, emulated_user_id)
         VALUES ($1, $2, $3)
         RETURNING *`,
        [payload.registerId, payload.userId, payload.emulatedUserId ?? null]
      );
      return mapRegisterShift(result.rows[0]);
    } catch (error) {
      logger.error('Error creating register shift:', error);
      throw new DatabaseError('Failed to start shift');
    }
  }

  /** Guarded on `ended_at IS NULL` so ending an already-ended shift twice is a no-op, not a second event. */
  async endRegisterShift(shiftId: string, reason: string): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        `UPDATE register_shifts SET ended_at = NOW(), end_reason = $2
         WHERE id = $1 AND ended_at IS NULL
         RETURNING *`,
        [shiftId, reason]
      );
      return result.rows[0] ? mapRegisterShift(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error ending register shift:', error);
      throw new DatabaseError('Failed to end shift');
    }
  }

  /** Bump a shift's idle clock. Guarded on `ended_at IS NULL` so a stale client cannot revive an ended shift. */
  async touchRegisterShiftActivity(shiftId: string): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        `UPDATE register_shifts SET last_activity_at = NOW()
         WHERE id = $1 AND ended_at IS NULL
         RETURNING *`,
        [shiftId]
      );
      return result.rows[0] ? mapRegisterShift(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error touching register shift activity:', error);
      throw new DatabaseError('Failed to record shift activity');
    }
  }

  // Register overrides (manager override — migration 019)

  /**
   * Mint a grant row. `shiftId` and `requestedByUserId` are nullable at the
   * schema level — a register can be authenticated with no shift open at
   * all, e.g. a `require_sign_in = false` till — so both simply go in as
   * given rather than being defaulted here.
   */
  async createRegisterOverride(payload: {
    registerId: string;
    shiftId: string | null;
    approverUserId: string;
    requestedByUserId: string | null;
    action: string;
    grantPrefix: string;
    grantHash: string;
    expiresAt: number;
    reason: string | null;
  }): Promise<DbRow> {
    try {
      const result = await this.pool.query(
        `INSERT INTO register_overrides
          (register_id, shift_id, approver_user_id, requested_by_user_id, action,
           grant_prefix, grant_hash, expires_at, reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [
          payload.registerId,
          payload.shiftId,
          payload.approverUserId,
          payload.requestedByUserId,
          payload.action,
          payload.grantPrefix,
          payload.grantHash,
          new Date(payload.expiresAt),
          payload.reason,
        ]
      );
      return mapRegisterOverride(result.rows[0]);
    } catch (error) {
      logger.error('Error creating register override:', error);
      throw new DatabaseError('Failed to create override grant');
    }
  }

  /**
   * Every row sharing a grant's 8-character prefix, spent or not — the
   * service layer does the bcrypt comparison and the state checks, same
   * shape as `getPairingCredentialsByPrefix`/`getRegisterCredentialsByTokenPrefix`.
   */
  async getRegisterOverridesByPrefix(prefix: string): Promise<DbRow[]> {
    try {
      const result = await this.pool.query(
        'SELECT * FROM register_overrides WHERE grant_prefix = $1',
        [prefix]
      );
      return result.rows.map(mapRegisterOverride);
    } catch (error) {
      logger.error('Error getting register overrides by prefix:', error);
      throw new DatabaseError('Failed to get override grants');
    }
  }

  /**
   * Spend a grant. Guarded on `consumed_at IS NULL` so a race between two
   * concurrent consume attempts for the same grant can only ever succeed
   * once — the loser gets zero rows changed and reads back as null, the same
   * shape `redeemPairingCredential` uses for the equivalent race.
   */
  async consumeRegisterOverride(
    id: string,
    payload: { entity: string | null; entityId: string | null; beforeValue: string | null; afterValue: string | null }
  ): Promise<DbRow | null> {
    try {
      const result = await this.pool.query(
        `UPDATE register_overrides
         SET consumed_at = NOW(), entity = $2, entity_id = $3, before_value = $4, after_value = $5
         WHERE id = $1 AND consumed_at IS NULL
         RETURNING *`,
        [id, payload.entity, payload.entityId, payload.beforeValue, payload.afterValue]
      );
      return result.rows[0] ? mapRegisterOverride(result.rows[0]) : null;
    } catch (error) {
      logger.error('Error consuming register override:', error);
      throw new DatabaseError('Failed to consume override grant');
    }
  }

  /**
   * The override log for the admin listing route — every grant ever issued
   * in the org, spent or not, newest first. Scoped to `orgId` via a join on
   * `registers`, since `register_overrides` carries no `org_id` of its own.
   * Uses {@link mapRegisterOverrideSummary}, never the internal mapper: this
   * is the one path that hands override rows back to a route, and the grant
   * hash must never be part of that response.
   */
  async getRegisterOverrides(filter: {
    orgId: string;
    limit: number;
    offset: number;
    registerId?: string;
    approverUserId?: string;
  }): Promise<{ overrides: DbRow[]; total: number }> {
    try {
      const conditions = ['r.org_id = $1'];
      const params: unknown[] = [filter.orgId];
      if (filter.registerId) {
        params.push(filter.registerId);
        conditions.push(`o.register_id = $${params.length}`);
      }
      if (filter.approverUserId) {
        params.push(filter.approverUserId);
        conditions.push(`o.approver_user_id = $${params.length}`);
      }
      const where = conditions.join(' AND ');

      const countResult = await this.pool.query(
        `SELECT COUNT(*) AS count FROM register_overrides o
         JOIN registers r ON r.id = o.register_id
         WHERE ${where}`,
        params
      );

      const limitParamIndex = params.length + 1;
      const offsetParamIndex = params.length + 2;
      const rowsResult = await this.pool.query(
        `SELECT o.*,
                a.name AS approver_name,
                q.name AS requested_by_name,
                r.display_code AS register_display_code
         FROM register_overrides o
         JOIN registers r ON r.id = o.register_id
         LEFT JOIN users a ON a.id = o.approver_user_id
         LEFT JOIN users q ON q.id = o.requested_by_user_id
         WHERE ${where}
         ORDER BY o.created_at DESC
         LIMIT $${limitParamIndex} OFFSET $${offsetParamIndex}`,
        [...params, filter.limit, filter.offset]
      );

      return {
        overrides: rowsResult.rows.map(mapRegisterOverrideSummary),
        total: Number(countResult.rows[0].count),
      };
    } catch (error) {
      logger.error('Error getting register overrides:', error);
      throw new DatabaseError('Failed to get override log');
    }
  }

  /**
   * The shift log: who stood at which till, when, and how the shift ended.
   *
   * `register_shifts` had no list query before this — every other method
   * fetches exactly one shift, because that is all a till needs. Nothing could
   * answer "who was on this register on Tuesday", which is the question the
   * table exists to answer and the reason a shift is recorded at all.
   *
   * Scoped to `orgId` through a join on `registers`, since `register_shifts`
   * carries no `org_id` of its own — the same route `getRegisterOverrides`
   * takes, and for the same reason: without it, a bare register id from
   * another shop would read that shop's roster.
   *
   * Ordered by `started_at DESC`, tie-broken on `id` so a page boundary cannot
   * show the same row twice when two shifts share a timestamp.
   */
  async getRegisterShifts(filter: {
    orgId: string;
    limit: number;
    offset: number;
    registerId?: string;
    locationId?: string;
    userId?: string;
    openOnly?: boolean;
    from?: number;
    to?: number;
  }): Promise<{ shifts: DbRow[]; total: number }> {
    try {
      const conditions = ['r.org_id = $1'];
      const params: unknown[] = [filter.orgId];

      if (filter.registerId) {
        params.push(filter.registerId);
        conditions.push(`s.register_id = $${params.length}`);
      }
      if (filter.locationId) {
        params.push(filter.locationId);
        conditions.push(`r.location_id = $${params.length}`);
      }
      if (filter.userId) {
        params.push(filter.userId);
        conditions.push(`s.user_id = $${params.length}`);
      }
      if (filter.openOnly) {
        conditions.push('s.ended_at IS NULL');
      }
      if (filter.from !== undefined) {
        params.push(filter.from);
        conditions.push(`s.started_at >= to_timestamp($${params.length} / 1000.0)`);
      }
      if (filter.to !== undefined) {
        params.push(filter.to);
        conditions.push(`s.started_at <= to_timestamp($${params.length} / 1000.0)`);
      }

      const where = conditions.join(' AND ');

      const countResult = await this.pool.query(
        `SELECT COUNT(*) AS count FROM register_shifts s
         JOIN registers r ON r.id = s.register_id
         WHERE ${where}`,
        params
      );

      const rowsResult = await this.pool.query(
        `SELECT s.*,
                u.name AS cashier_name,
                u.email AS cashier_email,
                e.name AS emulated_user_name,
                r.name AS register_name,
                r.display_code AS register_display_code,
                l.name AS location_name
         FROM register_shifts s
         JOIN registers r ON r.id = s.register_id
         LEFT JOIN locations l ON l.id = r.location_id
         LEFT JOIN users u ON u.id = s.user_id
         LEFT JOIN users e ON e.id = s.emulated_user_id
         WHERE ${where}
         ORDER BY s.started_at DESC, s.id DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, filter.limit, filter.offset]
      );

      return {
        shifts: rowsResult.rows.map(mapRegisterShiftSummary),
        total: Number(countResult.rows[0].count),
      };
    } catch (error) {
      logger.error('Error getting register shifts:', error);
      throw new DatabaseError('Failed to get the shift log');
    }
  }

}

/**
 * A payment_attempts row in the shape the application uses.
 *
 * `cart_snapshot` comes back parsed from JSONB on Postgres but as text on
 * SQLite, so both adapters funnel through the same tolerant read.
 */
function mapPaymentAttempt(row: DbRow): PaymentAttempt {
  return {
    id: String(row.id),
    orgId: row.org_id ?? null,
    registerId: row.register_id ?? null,
    cashierUserId: row.cashier_user_id ?? null,
    shiftId: row.shift_id ?? null,
    amountCents: Number(row.amount_cents),
    currency: String(row.currency),
    provider: String(row.provider),
    chargeId: row.charge_id ?? null,
    status: row.status,
    failureReason: row.failure_reason ?? null,
    orderId: row.order_id ?? null,
    cartSnapshot: parseCartSnapshot(row.cart_snapshot),
    createdAt: toEpochMillis(row.created_at),
    updatedAt: toEpochMillis(row.updated_at),
  };
}

function parseCartSnapshot(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    // A snapshot we cannot read is a reporting inconvenience, never a reason to
    // fail the lookup that someone is using to reconcile a real charge.
    return null;
  }
}

function toEpochMillis(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  return Number(value);
}
