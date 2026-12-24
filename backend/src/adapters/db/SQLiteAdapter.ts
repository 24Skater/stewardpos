import { quoteItemFromRow, quoteItemProductColumns } from './quoteItems';
import {
  INVOICE_ORG_ID,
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
  PO_ORG_ID,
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
import Database from 'better-sqlite3';
import { SqliteIdentities } from './sqliteIdentities';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import logger from '../../utils/logger';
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
import type {
  DeliveryMark,
  DueDelivery,
  WebhookDeliveryRow,
  WebhookSubscription,
} from '../../services/webhookDelivery';

const PO_SELECT = `SELECT p.id, p.number, p.vendor_id, v.name AS vendor_name, p.status, p.expected_at, p.notes, p.created_at
  FROM purchase_orders p JOIN vendors v ON v.id = p.vendor_id`;

const INVOICE_SELECT = `SELECT i.id, i.number, i.customer_id, c.name AS customer_name, i.quote_id, i.status,
  i.issue_date, i.due_date, i.subtotal_cents, i.tax_cents, i.total_cents, i.paid_cents, i.notes, i.created_at
  FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id`;

const GIFT_CARD_SELECT =`SELECT c.id, c.last4, c.status, c.expires_at, c.created_at,
  COALESCE((SELECT SUM(amount_cents) FROM gift_card_ledger WHERE gift_card_id = c.id), 0) AS balance_cents
  FROM gift_cards c`;

const toGiftCardRef = (r: DbRow): GiftCardRef => ({
  id: r.id,
  last4: r.last4,
  status: r.status,
  expiresAt: r.expires_at,
});

const toGiftCard = (r: DbRow): GiftCard => ({
  ...toGiftCardRef(r),
  balanceCents: Number(r.balance_cents),
  createdAt: r.created_at,
});

const TAX_RATE_COLS ='id, jurisdiction_id, name, rate_bps, active';

const MODIFIER_GROUP_COLS = 'id, name, default_min_selections, default_max_selections, default_is_required';
const MODIFIER_OPTION_COLS = 'id, group_id, name, price_delta_cents, sort_order, is_default, sold_out';

const toTaxJurisdiction = (r: DbRow): TaxJurisdiction => ({ id: r.id, name: r.name });

const toTaxRate = (r: DbRow): TaxRate => ({
  id: r.id,
  jurisdictionId: r.jurisdiction_id,
  name: r.name,
  rateBps: r.rate_bps,
  active: r.active === 1,
});

const toQuickKey = (r: DbRow): QuickKey => ({
  id: r.id,
  registerId: r.register_id ?? null,
  productId: r.product_id,
  position: Number(r.position),
});

const toTaxClass = (r: DbRow, links: DbRow[]): TaxClass => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  rateIds: links.filter((l) => l.class_id === r.id).map((l) => l.rate_id),
});

/** A bad jurisdiction or rate id is the caller's mistake (400); anything else is a fault. */
function taxWriteError(error: unknown, action: string): Error {
  if ((error as { code?: string } | null)?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
    return new ValidationError('Unknown jurisdiction or rate');
  }
  logger.error(`Error trying to ${action}:`, error);
  return new DatabaseError(`Failed to ${action}`);
}

const WEBHOOK_SUB_COLS = `id, url, events, active, created_at, include_customer_contact,
  (secret_prev_enc IS NOT NULL AND secret_prev_expires_at > ?) AS rotating`;

function toWebhookSubscription(r: DbRow): WebhookSubscription {
  return {
    id: r.id,
    url: r.url,
    events: JSON.parse(r.events),
    active: r.active === 1,
    createdAt: r.created_at,
    includeCustomerContact: r.include_customer_contact !== 0,
    rotating: r.rotating === 1,
  };
}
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
import { boundsForZone, paddedBounds, zoneRangeSql, sqliteTs } from './localDayRange';
import { bucketOrdersByLocalDay, bucketOrdersByLocalHour, effectiveZone } from './timezoneBucketing';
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

export interface SQLiteConfig {
  filename: string;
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
    expiresAt: row.expires_at ?? null,
    createdAt: row.created_at,
    usedAt: row.used_at ?? null,
    usedOrderId: row.used_order_id,
  };
}


/**
 * Turn an `orders` row into the camelCase DTO the API publishes.
 *
 * The counterpart of `mapOrderRow` in the Postgres adapter, and extracted for
 * the same reason: this shape was written out inline at five call sites, so a
 * new column had to be remembered five times. The card fields were already
 * missing from every read path here.
 */
export function mapOrderRow(order: DbRow): DbRow {
  return {
    id: order.id,
    createdAt: order.created_at,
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


/** Turn an `order_items` row into the camelCase DTO the API publishes. */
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
    openedAt: row.opened_at,
    closedAt: row.closed_at ?? null,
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
    createdAt: row.created_at,
    registerId: row.register_id ?? null,
    tenderTypeId: row.tender_type_id ?? null,
    tenderName: row.tender_name ?? null,
  };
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
    enabled: Boolean(row.enabled),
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
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

/**
 * Turn a `registers` row into the camelCase DTO the API publishes.
 *
 * The five flag columns are coerced through `Boolean(...)` rather than
 * passed through raw: SQLite stores them as `0`/`1`, and the Postgres
 * adapter's equivalent mapper must produce the exact same JSON shape from
 * its native `true`/`false` columns, or the same register serializes
 * differently per environment.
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
    lastSeenAt: row.last_seen_at == null ? null : Number(row.last_seen_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

/** A `display_states` row. */
function mapDisplayState(row: DbRow): DbRow {
  return {
    registerId: String(row.register_id),
    orgId: String(row.org_id),
    version: Number(row.version),
    snapshot: JSON.parse(String(row.snapshot)),
    baseCents: Number(row.base_cents),
    choice: row.choice == null ? null : JSON.parse(String(row.choice)),
    updatedAt: Number(row.updated_at),
  };
}

/** A `customer_displays` row; the hashes stay in it for the service's bcrypt compare and never reach a route. */
function mapCustomerDisplay(row: DbRow): DbRow {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    registerId: String(row.register_id),
    isTouch: Boolean(row.is_touch),
    pairingCodeHash: row.pairing_code_hash,
    pairingExpiresAt: Number(row.pairing_expires_at),
    tokenHash: row.token_hash ?? null,
    enrolledAt: row.enrolled_at == null ? null : Number(row.enrolled_at),
    createdBy: row.created_by ?? null,
    createdAt: Number(row.created_at),
    revokedAt: row.revoked_at == null ? null : Number(row.revoked_at),
  };
}

/**
 * Turn a `register_credentials` row into the camelCase DTO the service layer
 * consumes. Includes the hash columns — this is an internal shape used only
 * by `services/registerEnrolment.ts` for its own `bcrypt.compare` calls,
 * never returned directly by a route.
 */
function mapRegisterCredential(row: DbRow): DbRow {
  return {
    id: String(row.id),
    registerId: String(row.register_id),
    pairingCodePrefix: row.pairing_code_prefix,
    pairingCodeHash: row.pairing_code_hash,
    pairingExpiresAt: Number(row.pairing_expires_at),
    tokenPrefix: row.token_prefix ?? null,
    tokenHash: row.token_hash ?? null,
    enrolledAt: row.enrolled_at == null ? null : Number(row.enrolled_at),
    lastUsedAt: row.last_used_at == null ? null : Number(row.last_used_at),
    revokedAt: row.revoked_at == null ? null : Number(row.revoked_at),
    revokedBy: row.revoked_by ?? null,
    revokeReason: row.revoke_reason ?? null,
    createdBy: row.created_by ?? null,
    createdAt: Number(row.created_at),
  };
}

/**
 * The organization every row implicitly belongs to when `org_id` is NULL —
 * see migration 014's note on `users.org_id`. Filtering PIN candidates by org
 * has to fall back the same way `authenticate` does (`auth.ts`,
 * `DEFAULT_ORG_ID`), or every existing user — none of whom have `org_id` set
 * — would be invisible to the PIN uniqueness check and to sign-in.
 */
const DEFAULT_ORG_ID = '00000000-0000-0000-0000-000000000001';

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
    orgId: row.org_id ?? DEFAULT_ORG_ID,
    identityId: row.identity_id ?? null,
    pinHash: row.pin_hash ?? null,
    pinSetAt: row.pin_set_at == null ? null : Number(row.pin_set_at),
    pinFailedCount: Number(row.pin_failed_count ?? 0),
    pinLockedUntil: row.pin_locked_until == null ? null : Number(row.pin_locked_until),
    canOverride: Boolean(row.can_override),
    lastLoginAt: row.last_login_at == null ? null : Number(row.last_login_at),
    createdAt: Number(row.created_at),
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
    startedAt: Number(row.started_at),
    lastActivityAt: Number(row.last_activity_at),
    endedAt: row.ended_at == null ? null : Number(row.ended_at),
    endReason: row.end_reason ?? null,
    createdAt: Number(row.created_at),
  };
}

/**
 * A shift row for the admin shift log, with the names joined in. Counterpart
 * to the Postgres mapper of the same name — see there for why the reporting
 * shape is separate from the till's internal one.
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
    expiresAt: Number(row.expires_at),
    consumedAt: row.consumed_at == null ? null : Number(row.consumed_at),
    entity: row.entity ?? null,
    entityId: row.entity_id ?? null,
    beforeValue: row.before_value ?? null,
    afterValue: row.after_value ?? null,
    reason: row.reason ?? null,
    createdAt: Number(row.created_at),
    // Joined for display. This log exists to answer "who authorised what", and
    // a table of raw UUIDs cannot answer it.
    approverName: row.approver_name ?? null,
    requestedByName: row.requested_by_name ?? null,
    registerDisplayCode: row.register_display_code ?? null,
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
    expiresAt: Number(row.expires_at),
    consumedAt: row.consumed_at == null ? null : Number(row.consumed_at),
    entity: row.entity ?? null,
    entityId: row.entity_id ?? null,
    beforeValue: row.before_value ?? null,
    afterValue: row.after_value ?? null,
    reason: row.reason ?? null,
    createdAt: Number(row.created_at),
  };
}

export class SQLiteAdapter {
  private db: Database.Database;

  constructor(config: SQLiteConfig) {
    // Ensure directory exists
    const dir = path.dirname(config.filename);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    this.db = new Database(config.filename);
    
    // Enable WAL mode for better concurrency
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');

    logger.info('SQLite adapter initialized');
  }

  /** Sign-in identities (T-62b); reached through services/systemDb.ts, as Postgres's are. */
  identityStore(): SqliteIdentities {
    return new SqliteIdentities(this.db);
  }

  async testConnection(): Promise<boolean> {
    try {
      this.db.prepare('SELECT 1 as test').get();
      logger.info('SQLite connection test successful');
      return true;
    } catch (error) {
      logger.error('SQLite connection test failed:', error);
      return false;
    }
  }

  // User Operations
  async getUserByEmail(email: string): Promise<Record<string, unknown> | null> {
    try {
      const user = this.db
        .prepare(
          `SELECT u.*, 
                  GROUP_CONCAT(r.id) as role_ids
           FROM users u
           LEFT JOIN user_roles ur ON u.id = ur.user_id
           LEFT JOIN roles r ON ur.role_id = r.id
           WHERE u.email = ?
           GROUP BY u.id`
        )
        .get(email) as any;

      if (!user) {
        return null;
      }

      // Get roles with permissions
      const roleIds = user.role_ids ? user.role_ids.split(',') : [];
      const roles = [];
      
      for (const roleId of roleIds) {
        const role = this.db
          .prepare('SELECT * FROM roles WHERE id = ?')
          .get(roleId) as any;
        
        if (role) {
          roles.push({
            id: role.id,
            name: role.name,
            systemRole: role.system_role,
            permissions: JSON.parse(role.permissions),
          });
        }
      }

      return {
        id: user.id,
        email: user.email,
        passwordHash: user.password_hash,
        mustChangePassword: Number(user.must_change_password ?? 0) === 1,
        name: user.name,
        roleIds,
        status: user.status,
        // Still genuinely nullable here, unlike Postgres: SQLite has no
        // ALTER COLUMN, so migration 026 could not add the constraint or the
        // default. See that migration for why nothing is lost by it - every
        // org-scoped query reads through `COALESCE(org_id, <default>)`.
        orgId: user.org_id ?? DEFAULT_ORG_ID,
        identityId: user.identity_id ?? null,
        // Lockout state (migration 025). Already epoch milliseconds here,
        // where Postgres stores a timestamp and converts on the way out.
        passwordFailedCount: Number(user.password_failed_count ?? 0),
        passwordLockedUntil: user.password_locked_until ?? null,
        lastLoginAt: user.last_login_at,
        createdAt: user.created_at,
        roles,
      };
    } catch (error) {
      logger.error('Error getting user by email:', error);
      throw new DatabaseError('Failed to get user');
    }
  }

  async updateUserLastLogin(userId: string): Promise<void> {
    try {
      const now = Date.now();
      this.db
        .prepare('UPDATE users SET last_login_at = ? WHERE id = ?')
        .run(now, userId);
    } catch (error) {
      logger.error('Error updating user last login:', error);
      throw new DatabaseError('Failed to update user');
    }
  }

  // Product Operations
  /** See the Postgres adapter: `limit` is opt-in, with no default cap. */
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
        // See the Postgres adapter: unescaped, a search for `%` matched the
        // whole catalog. SQLite additionally needs the ESCAPE clause spelled
        // out — unlike Postgres it has no default escape character, so the
        // backslashes would otherwise be matched as literal backslashes.
        const like = `%${escapeLike(query.q)}%`;
        conditions.push(`(
          p.name LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR p.barcode LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR EXISTS (
            SELECT 1 FROM product_variants v
            WHERE v.product_id = p.id
              AND (v.sku LIKE ? ESCAPE '\\' COLLATE NOCASE
                   OR v.barcode LIKE ? ESCAPE '\\' COLLATE NOCASE)
          )
        )`);
        params.push(like, like, like, like);
      }

      if (query.category) {
        conditions.push('p.category = ?');
        params.push(query.category);
      }

      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const { total } = this.db
        .prepare(`SELECT COUNT(*) AS total FROM products p ${where}`)
        .get(...params) as { total: number };

      let paging = '';
      const pagingParams: unknown[] = [];
      if (query.limit != null) {
        paging += ' LIMIT ?';
        pagingParams.push(query.limit);
      }
      if (query.offset != null) {
        // SQLite requires a LIMIT before OFFSET; -1 means "no limit".
        if (query.limit == null) paging += ' LIMIT -1';
        paging += ' OFFSET ?';
        pagingParams.push(query.offset);
      }

      const products = this.db
        .prepare(`SELECT p.* FROM products p ${where} ORDER BY p.name ASC${paging}`)
        .all(...params, ...pagingParams) as DbRow[];

      // Get variants for each product
      const productsWithVariants = products.map((product) => {
        const variants = this.db
          .prepare(
          // Ordered to match the Postgres side: a product's variants must
          // come back in the same order every time, and the same order on
          // both adapters, or a list reshuffles itself between reads.
          'SELECT * FROM product_variants WHERE product_id = ? ORDER BY size, color, sku'
        )
          .all(product.id) as DbRow[];

        return {
          id: product.id,
          name: product.name,
          description: product.description,
          category: product.category,
          basePrice: centsToDollars(product.base_price_cents),
          image: product.image,
          barcode: product.barcode,
          taxClassId: product.tax_class_id ?? null,
          soldOut: product.sold_out === 1,
          ...openPriceFields(product),
          // Lets the register know to open the option picker without fetching every product.
          hasModifiers: this.db
            .prepare(
              `SELECT 1 FROM product_modifier_groups b JOIN modifier_groups g ON g.id = b.group_id
               WHERE b.product_id = ? AND g.deleted_at IS NULL LIMIT 1`
            )
            .get(product.id) !== undefined,
          variants: variants.map((v) => mapVariantRow(v, this.readVariantOptions(String(v.id)))),
          createdAt: product.created_at,
          updatedAt: product.updated_at,
        };
      });

      return { products: productsWithVariants, total };
    } catch (error) {
      logger.error('Error getting all products:', error);
      throw new DatabaseError('Failed to get products');
    }
  }

  async getProductById(id: string): Promise<any | null> {
    try {
      const product = this.db
        .prepare('SELECT * FROM products WHERE id = ?')
        .get(id) as any;

      if (!product) {
        return null;
      }

      const variants = this.db
        .prepare(
          // Ordered to match the Postgres side: a product's variants must
          // come back in the same order every time, and the same order on
          // both adapters, or a list reshuffles itself between reads.
          'SELECT * FROM product_variants WHERE product_id = ? ORDER BY size, color, sku'
        )
        .all(id) as DbRow[];

      return {
        id: product.id,
        name: product.name,
        description: product.description,
        category: product.category,
        basePrice: centsToDollars(product.base_price_cents),
        image: product.image,
        barcode: product.barcode,
        taxClassId: product.tax_class_id ?? null,
        soldOut: product.sold_out === 1,
        modifierGroups: await this.listProductModifierGroups(id),
        ...openPriceFields(product),
        variants: variants.map((v) => mapVariantRow(v, this.readVariantOptions(String(v.id)))),
        createdAt: product.created_at,
        updatedAt: product.updated_at,
      };
    } catch (error) {
      logger.error('Error getting product by ID:', error);
      throw new DatabaseError('Failed to get product');
    }
  }

  async createProduct(product: Record<string, unknown>): Promise<Record<string, unknown>> {
    // Built lazily (inside the caller's try) so a closed connection surfaces as DatabaseError.
    const transaction = () => this.db.transaction(() => {
      // Insert product
      const now = Date.now();
      const productResult = this.db
        .prepare(
          `INSERT INTO products (name, description, category, base_price_cents, image, barcode, tax_class_id,
                                 open_price, open_price_min_cents, open_price_max_cents, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          product.name ?? null,
          product.description ?? null,
          product.category ?? null,
          toCentsOrNull(product.basePrice),
          product.image ?? null,
          product.barcode ?? null,
          product.taxClassId ?? null,
          product.openPrice === true ? 1 : 0,
          product.openPriceMinCents ?? null,
          product.openPriceMaxCents ?? null,
          now,
          now
        );

      const productId = productResult.lastInsertRowid as number;

      // Get the created product to get the generated ID
      const createdProduct = this.db
        .prepare('SELECT * FROM products WHERE rowid = ?')
        .get(productId) as any;

      // Insert variants if provided
      const variants = [];
      if (Array.isArray(product.variants) && product.variants.length > 0) {
        for (const variant of product.variants) {
          const normalized = normalizeVariantOptions(variant);
          const variantResult = this.db
            .prepare(
              `INSERT INTO product_variants 
               (product_id, size, color, price_override_cents, price_delta_cents, sku, barcode, stock, enabled)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              createdProduct.id,
              normalized.size,
              normalized.color,
              toCentsOrNull(variant.priceOverride),
              toCentsOrNull(variant.priceDelta),
              variant.sku,
              variant.barcode,
              variant.stock || 0,
              variant.enabled !== false ? 1 : 0
            );

          const createdVariant = this.db
            .prepare('SELECT * FROM product_variants WHERE rowid = ?')
            .get(variantResult.lastInsertRowid) as any;

          this.writeVariantOptions(createdProduct.id, createdVariant.id, normalized.options);
          variants.push(mapVariantRow(createdVariant, this.readVariantOptions(createdVariant.id)));
        }
      }

      return {
        id: createdProduct.id,
        name: createdProduct.name,
        description: createdProduct.description,
        category: createdProduct.category,
        basePrice: centsToDollars(createdProduct.base_price_cents),
        image: createdProduct.image,
        barcode: createdProduct.barcode,
        taxClassId: createdProduct.tax_class_id ?? null,
        ...openPriceFields(createdProduct),
        variants,
        createdAt: createdProduct.created_at,
        updatedAt: createdProduct.updated_at,
      };
    });

    try {
      return transaction()();
    } catch (error) {
      logger.error('Error creating product:', error);
      throw new DatabaseError('Failed to create product');
    }
  }

  async updateProduct(id: string, product: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    try {
      const now = Date.now();
      const result = this.db
        .prepare(
          // COALESCE for the same reason as the Postgres adapter: every field on
          // the update schema is optional, and writing the parameters straight
          // through wipes whatever the caller did not send.
          `UPDATE products 
           SET name = COALESCE(?, name),
               description = COALESCE(?, description),
               category = COALESCE(?, category),
               base_price_cents = COALESCE(?, base_price_cents),
               image = COALESCE(?, image),
               barcode = COALESCE(?, barcode),
               tax_class_id = CASE WHEN ? THEN ? ELSE tax_class_id END,
               open_price = COALESCE(?, open_price),
               open_price_min_cents = CASE WHEN ? THEN ? ELSE open_price_min_cents END,
               open_price_max_cents = CASE WHEN ? THEN ? ELSE open_price_max_cents END,
               updated_at = ?
           WHERE id = ?`
        )
        .run(
          product.name,
          product.description,
          product.category,
          toCentsOrNull(product.basePrice),
          product.image,
          product.barcode,
          'taxClassId' in product ? 1 : 0,
          product.taxClassId ?? null,
          product.openPrice === undefined ? null : product.openPrice ? 1 : 0,
          'openPriceMinCents' in product ? 1 : 0,
          product.openPriceMinCents ?? null,
          'openPriceMaxCents' in product ? 1 : 0,
          product.openPriceMaxCents ?? null,
          now,
          id
        );

      if (result.changes === 0) {
        return null;
      }

      const updated = this.db
        .prepare('SELECT * FROM products WHERE id = ?')
        .get(id) as any;

      return {
        id: updated.id,
        name: updated.name,
        description: updated.description,
        category: updated.category,
        basePrice: centsToDollars(updated.base_price_cents),
        image: updated.image,
        barcode: updated.barcode,
        taxClassId: updated.tax_class_id ?? null,
        ...openPriceFields(updated),
        createdAt: updated.created_at,
        updatedAt: updated.updated_at,
      };
    } catch (error) {
      logger.error('Error updating product:', error);
      throw new DatabaseError('Failed to update product');
    }
  }

  async deleteProduct(id: string): Promise<boolean> {
    try {
      const result = this.db
        .prepare('DELETE FROM products WHERE id = ?')
        .run(id);
      return result.changes > 0;
    } catch (error) {
      logger.error('Error deleting product:', error);
      throw new DatabaseError('Failed to delete product');
    }
  }

  // Outbox Operations
  /** Synchronous so it can run inside the caller's better-sqlite3 transaction. */
  private insertOutboxEvent(type: string, data: unknown): void {
    const now = Date.now();
    const eventId = crypto.randomUUID();
    this.db
      .prepare('INSERT INTO outbox_events (id, event_type, payload, created_at) VALUES (?, ?, ?, ?)')
      .run(eventId, type, JSON.stringify(data), now);
    this.db
      .prepare(
        `INSERT INTO webhook_deliveries (id, org_id, event_id, subscription_id, next_attempt_at, created_at)
         SELECT lower(hex(randomblob(16))), org_id, ?, id, ?, ? FROM webhook_subscriptions
         WHERE active = 1 AND EXISTS (SELECT 1 FROM json_each(events) WHERE value = ?)`
      )
      .run(eventId, now, now, type);
  }

  async enqueueOutboxEvent(type: string, data: unknown): Promise<void> {
    try {
      this.db.transaction(() => this.insertOutboxEvent(type, data))();
    } catch (error) {
      logger.error('Error enqueueing outbox event:', error);
      throw new DatabaseError('Failed to enqueue event');
    }
  }

  /** Whether the subscription behind a delivery gets customer email and phone. Unknown delivery: no. */
  async getDeliveryContactScope(deliveryId: string): Promise<boolean> {
    try {
      const row = this.db
        .prepare(
          `SELECT s.include_customer_contact FROM webhook_deliveries d
           JOIN webhook_subscriptions s ON s.id = d.subscription_id WHERE d.id = ?`
        )
        .get(deliveryId) as DbRow | undefined;
      return row ? row.include_customer_contact !== 0 : false;
    } catch (error) {
      logger.error('Error reading webhook data scope:', error);
      throw new DatabaseError('Failed to read webhook data scope');
    }
  }

  async claimDueDeliveries(limit: number): Promise<DueDelivery[]> {
    try {
      // Leased for 5 minutes so an overlapping runner skips rows already taken.
      const claim = this.db.transaction(() => {
        const now = Date.now();
        const rows = this.db
          .prepare(
            `SELECT d.id, d.event_id, d.attempts, e.event_type, e.org_id, e.payload, e.created_at,
                    s.url, s.secret_enc, s.secret_prev_enc, s.secret_prev_expires_at
             FROM webhook_deliveries d
             JOIN outbox_events e ON e.id = d.event_id
             JOIN webhook_subscriptions s ON s.id = d.subscription_id
             WHERE d.status IN ('pending', 'failed') AND d.next_attempt_at <= ?
             ORDER BY d.next_attempt_at LIMIT ?`
          )
          .all(now, limit) as DbRow[];
        const lease = this.db.prepare('UPDATE webhook_deliveries SET next_attempt_at = ? WHERE id = ?');
        for (const r of rows) lease.run(now + 5 * 60_000, r.id);
        return rows;
      });
      return claim().map((r) => ({
        id: r.id,
        eventId: r.event_id,
        eventType: r.event_type,
        orgId: r.org_id,
        payload: JSON.parse(r.payload),
        createdAt: r.created_at,
        attempts: r.attempts,
        url: r.url,
        secretEnc: r.secret_enc,
        secretPrevEnc: r.secret_prev_enc,
        secretPrevExpiresAt: r.secret_prev_expires_at,
      }));
    } catch (error) {
      logger.error('Error claiming webhook deliveries:', error);
      throw new DatabaseError('Failed to claim webhook deliveries');
    }
  }

  async markDelivery(id: string, mark: DeliveryMark): Promise<void> {
    try {
      this.db
        .prepare(
          `UPDATE webhook_deliveries
           SET status = ?, attempts = ?, next_attempt_at = ?, last_status_code = ?, last_error = ?
           WHERE id = ?`
        )
        .run(mark.status, mark.attempts, mark.nextAttemptAt, mark.lastStatusCode, mark.lastError, id);
    } catch (error) {
      logger.error('Error marking webhook delivery:', error);
      throw new DatabaseError('Failed to update webhook delivery');
    }
  }

  // Tax engine: jurisdictions, rates, classes
  async listTaxJurisdictions(): Promise<TaxJurisdiction[]> {
    try {
      return (this.db.prepare('SELECT id, name FROM tax_jurisdictions ORDER BY name').all() as DbRow[]).map(toTaxJurisdiction);
    } catch (error) {
      logger.error('Error listing tax jurisdictions:', error);
      throw new DatabaseError('Failed to list tax jurisdictions');
    }
  }

  async createTaxJurisdiction(name: string): Promise<TaxJurisdiction> {
    try {
      const id = crypto.randomUUID();
      this.db.prepare('INSERT INTO tax_jurisdictions (id, name) VALUES (?, ?)').run(id, name);
      return { id, name };
    } catch (error) {
      logger.error('Error creating tax jurisdiction:', error);
      throw new DatabaseError('Failed to create tax jurisdiction');
    }
  }

  async updateTaxJurisdiction(id: string, name: string): Promise<TaxJurisdiction | null> {
    try {
      const changed = this.db.prepare('UPDATE tax_jurisdictions SET name = ? WHERE id = ?').run(name, id).changes;
      return changed > 0 ? { id, name } : null;
    } catch (error) {
      logger.error('Error updating tax jurisdiction:', error);
      throw new DatabaseError('Failed to update tax jurisdiction');
    }
  }

  async deleteTaxJurisdiction(id: string): Promise<boolean> {
    try {
      return this.db.prepare('DELETE FROM tax_jurisdictions WHERE id = ?').run(id).changes > 0;
    } catch (error) {
      logger.error('Error deleting tax jurisdiction:', error);
      throw new DatabaseError('Failed to delete tax jurisdiction');
    }
  }

  async listTaxRates(): Promise<TaxRate[]> {
    try {
      return (this.db.prepare(`SELECT ${TAX_RATE_COLS} FROM tax_rates ORDER BY name`).all() as DbRow[]).map(toTaxRate);
    } catch (error) {
      logger.error('Error listing tax rates:', error);
      throw new DatabaseError('Failed to list tax rates');
    }
  }

  private getTaxRate(id: string): TaxRate | null {
    const row = this.db.prepare(`SELECT ${TAX_RATE_COLS} FROM tax_rates WHERE id = ?`).get(id) as DbRow | undefined;
    return row ? toTaxRate(row) : null;
  }

  async createTaxRate(input: TaxRateInput): Promise<TaxRate> {
    try {
      const id = crypto.randomUUID();
      this.db
        .prepare('INSERT INTO tax_rates (id, jurisdiction_id, name, rate_bps, active) VALUES (?, ?, ?, ?, ?)')
        .run(id, input.jurisdictionId, input.name, input.rateBps, input.active ? 1 : 0);
      return this.getTaxRate(id) as TaxRate;
    } catch (error) {
      throw taxWriteError(error, 'create tax rate');
    }
  }

  async updateTaxRate(id: string, patch: Partial<TaxRateInput>): Promise<TaxRate | null> {
    try {
      this.db
        .prepare(
          `UPDATE tax_rates SET jurisdiction_id = COALESCE(?, jurisdiction_id), name = COALESCE(?, name),
             rate_bps = COALESCE(?, rate_bps), active = COALESCE(?, active) WHERE id = ?`
        )
        .run(
          patch.jurisdictionId ?? null,
          patch.name ?? null,
          patch.rateBps ?? null,
          patch.active === undefined ? null : patch.active ? 1 : 0,
          id
        );
      return this.getTaxRate(id);
    } catch (error) {
      throw taxWriteError(error, 'update tax rate');
    }
  }

  async deleteTaxRate(id: string): Promise<boolean> {
    try {
      return this.db.prepare('DELETE FROM tax_rates WHERE id = ?').run(id).changes > 0;
    } catch (error) {
      logger.error('Error deleting tax rate:', error);
      throw new DatabaseError('Failed to delete tax rate');
    }
  }

  async listTaxClasses(): Promise<TaxClass[]> {
    try {
      const rows = this.db.prepare('SELECT id, name, kind FROM tax_classes ORDER BY name').all() as DbRow[];
      const links = this.db.prepare('SELECT class_id, rate_id FROM tax_class_rates').all() as DbRow[];
      return rows.map((r) => toTaxClass(r, links));
    } catch (error) {
      logger.error('Error listing tax classes:', error);
      throw new DatabaseError('Failed to list tax classes');
    }
  }

  private getTaxClass(id: string): TaxClass | null {
    const row = this.db.prepare('SELECT id, name, kind FROM tax_classes WHERE id = ?').get(id) as DbRow | undefined;
    if (!row) return null;
    return toTaxClass(row, this.db.prepare('SELECT class_id, rate_id FROM tax_class_rates WHERE class_id = ?').all(id) as DbRow[]);
  }

  private setTaxClassRates(id: string, rateIds: string[]): void {
    this.db.prepare('DELETE FROM tax_class_rates WHERE class_id = ?').run(id);
    const insert = this.db.prepare('INSERT INTO tax_class_rates (class_id, rate_id) VALUES (?, ?)');
    for (const rateId of new Set(rateIds)) insert.run(id, rateId);
  }

  async createTaxClass(input: TaxClassInput): Promise<TaxClass> {
    try {
      const id = crypto.randomUUID();
      this.db.transaction(() => {
        this.db.prepare('INSERT INTO tax_classes (id, name, kind) VALUES (?, ?, ?)').run(id, input.name, input.kind);
        this.setTaxClassRates(id, input.rateIds);
      })();
      return this.getTaxClass(id) as TaxClass;
    } catch (error) {
      throw taxWriteError(error, 'create tax class');
    }
  }

  async updateTaxClass(id: string, patch: Partial<TaxClassInput>): Promise<TaxClass | null> {
    try {
      this.db.transaction(() => {
        this.db
          .prepare('UPDATE tax_classes SET name = COALESCE(?, name), kind = COALESCE(?, kind) WHERE id = ?')
          .run(patch.name ?? null, patch.kind ?? null, id);
        if (patch.rateIds && this.getTaxClass(id)) this.setTaxClassRates(id, patch.rateIds);
      })();
      return this.getTaxClass(id);
    } catch (error) {
      throw taxWriteError(error, 'update tax class');
    }
  }

  async deleteTaxClass(id: string): Promise<boolean> {
    try {
      return this.db.prepare('DELETE FROM tax_classes WHERE id = ?').run(id).changes > 0;
    } catch (error) {
      logger.error('Error deleting tax class:', error);
      throw new DatabaseError('Failed to delete tax class');
    }
  }

  // Modifiers
  private fetchModifierGroups(id?: string): ModifierGroup[] {
    const groups = (
      id === undefined
        ? this.db.prepare(`SELECT ${MODIFIER_GROUP_COLS} FROM modifier_groups WHERE deleted_at IS NULL ORDER BY name, id`).all()
        : this.db.prepare(`SELECT ${MODIFIER_GROUP_COLS} FROM modifier_groups WHERE deleted_at IS NULL AND id = ? ORDER BY name, id`).all(id)
    ) as DbRow[];
    const options = this.db
      .prepare(`SELECT ${MODIFIER_OPTION_COLS} FROM modifier_options WHERE deleted_at IS NULL ORDER BY sort_order, name, id`)
      .all() as DbRow[];
    return buildModifierGroups(groups, options);
  }

  async listModifierGroups(): Promise<ModifierGroup[]> {
    try {
      return this.fetchModifierGroups();
    } catch (error) {
      logger.error('Error listing modifier groups:', error);
      throw new DatabaseError('Failed to list modifier groups');
    }
  }

  async createModifierGroup(input: ModifierGroupInput): Promise<ModifierGroup> {
    try {
      const id = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO modifier_groups (id, name, default_min_selections, default_max_selections, default_is_required)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(id, input.name, input.defaultMinSelections, input.defaultMaxSelections, input.defaultIsRequired ? 1 : 0);
      return this.fetchModifierGroups(id)[0];
    } catch (error) {
      logger.error('Error creating modifier group:', error);
      throw new DatabaseError('Failed to create modifier group');
    }
  }

  async updateModifierGroup(id: string, patch: Partial<ModifierGroupInput>): Promise<ModifierGroup | null> {
    try {
      const changed = this.db
        .prepare(
          `UPDATE modifier_groups SET name = COALESCE(?, name),
             default_min_selections = COALESCE(?, default_min_selections),
             default_max_selections = CASE WHEN ? THEN ? ELSE default_max_selections END,
             default_is_required = COALESCE(?, default_is_required)
           WHERE id = ? AND deleted_at IS NULL`
        )
        .run(
          patch.name ?? null,
          patch.defaultMinSelections ?? null,
          patch.defaultMaxSelections !== undefined ? 1 : 0,
          patch.defaultMaxSelections ?? null,
          patch.defaultIsRequired === undefined ? null : patch.defaultIsRequired ? 1 : 0,
          id
        ).changes;
      return changed > 0 ? this.fetchModifierGroups(id)[0] : null;
    } catch (error) {
      logger.error('Error updating modifier group:', error);
      throw new DatabaseError('Failed to update modifier group');
    }
  }

  async deleteModifierGroup(id: string): Promise<boolean> {
    try {
      return this.db.prepare('UPDATE modifier_groups SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(Date.now(), id).changes > 0;
    } catch (error) {
      logger.error('Error deleting modifier group:', error);
      throw new DatabaseError('Failed to delete modifier group');
    }
  }

  /** Null when the group does not exist (or was deleted). */
  async createModifierOption(groupId: string, input: ModifierOptionInput): Promise<ModifierOption | null> {
    try {
      const id = crypto.randomUUID();
      const changed = this.db
        .prepare(
          `INSERT INTO modifier_options (id, group_id, name, price_delta_cents, sort_order, is_default, sold_out)
           SELECT ?, id, ?, ?, ?, ?, ? FROM modifier_groups WHERE id = ? AND deleted_at IS NULL`
        )
        .run(id, input.name, toCents(input.priceDelta), input.sortOrder, input.isDefault ? 1 : 0, input.soldOut ? 1 : 0, groupId).changes;
      return changed > 0 ? this.getModifierOption(id) : null;
    } catch (error) {
      logger.error('Error creating modifier option:', error);
      throw new DatabaseError('Failed to create modifier option');
    }
  }

  private getModifierOption(id: string): ModifierOption | null {
    const row = this.db
      .prepare(`SELECT ${MODIFIER_OPTION_COLS} FROM modifier_options WHERE id = ? AND deleted_at IS NULL`)
      .get(id) as DbRow | undefined;
    return row ? mapModifierOption(row) : null;
  }

  async updateModifierOption(id: string, patch: Partial<ModifierOptionInput>): Promise<ModifierOption | null> {
    try {
      this.db
        .prepare(
          `UPDATE modifier_options SET name = COALESCE(?, name), price_delta_cents = COALESCE(?, price_delta_cents),
             sort_order = COALESCE(?, sort_order), is_default = COALESCE(?, is_default), sold_out = COALESCE(?, sold_out)
           WHERE id = ? AND deleted_at IS NULL`
        )
        .run(
          patch.name ?? null,
          patch.priceDelta === undefined ? null : toCents(patch.priceDelta),
          patch.sortOrder ?? null,
          patch.isDefault === undefined ? null : patch.isDefault ? 1 : 0,
          patch.soldOut === undefined ? null : patch.soldOut ? 1 : 0,
          id
        );
      return this.getModifierOption(id);
    } catch (error) {
      logger.error('Error updating modifier option:', error);
      throw new DatabaseError('Failed to update modifier option');
    }
  }

  async deleteModifierOption(id: string): Promise<boolean> {
    try {
      return this.db.prepare('UPDATE modifier_options SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(Date.now(), id).changes > 0;
    } catch (error) {
      logger.error('Error deleting modifier option:', error);
      throw new DatabaseError('Failed to delete modifier option');
    }
  }

  /** The groups a product sells, with the binding's overrides applied and live options only. */
  async listProductModifierGroups(productId: string): Promise<ProductModifierGroup[]> {
    try {
      const rows = this.db
        .prepare(
          `SELECT g.id AS group_id, g.name, g.default_min_selections, g.default_max_selections, g.default_is_required,
                  b.sort_order, b.override_min, b.override_max, b.override_is_required
           FROM product_modifier_groups b JOIN modifier_groups g ON g.id = b.group_id
           WHERE b.product_id = ? AND g.deleted_at IS NULL ORDER BY b.sort_order, g.name, g.id`
        )
        .all(productId) as DbRow[];
      const options = this.db
        .prepare(`SELECT ${MODIFIER_OPTION_COLS} FROM modifier_options WHERE deleted_at IS NULL ORDER BY sort_order, name, id`)
        .all() as DbRow[];
      return buildProductModifierGroups(rows, options);
    } catch (error) {
      logger.error('Error listing product modifier groups:', error);
      throw new DatabaseError('Failed to list product modifier groups');
    }
  }

  /** Replaces the product's bindings. An unknown product or group is a 400. */
  async setProductModifierGroups(productId: string, bindings: ProductModifierBinding[]): Promise<ProductModifierGroup[]> {
    try {
      this.db.transaction(() => {
        this.db.prepare('DELETE FROM product_modifier_groups WHERE product_id = ?').run(productId);
        const insert = this.db.prepare(
          `INSERT INTO product_modifier_groups (id, product_id, group_id, sort_order, override_min, override_max, override_is_required)
           SELECT ?, ?, id, ?, ?, ?, ? FROM modifier_groups WHERE id = ? AND deleted_at IS NULL`
        );
        for (const b of bindings) {
          const changed = insert.run(
            crypto.randomUUID(),
            productId,
            b.sortOrder,
            b.overrideMin,
            b.overrideMax,
            b.overrideIsRequired === null ? null : b.overrideIsRequired ? 1 : 0,
            b.groupId
          ).changes;
          if (changed === 0) throw new ValidationError('Unknown modifier group');
        }
      })();
    } catch (error) {
      if (error instanceof ValidationError) throw error;
      if ((error as { code?: string } | null)?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
        throw new ValidationError('Unknown product or modifier group');
      }
      logger.error('Error setting product modifier groups:', error);
      throw new DatabaseError('Failed to set product modifier groups');
    }
    return this.listProductModifierGroups(productId);
  }

  async setProductSoldOut(productId: string, soldOut: boolean): Promise<boolean> {
    try {
      return this.db.prepare('UPDATE products SET sold_out = ? WHERE id = ?').run(soldOut ? 1 : 0, productId).changes > 0;
    } catch (error) {
      logger.error('Error setting product sold out:', error);
      throw new DatabaseError('Failed to update product');
    }
  }

  // Quick keys (favorites grid)
  async listQuickKeys(registerId: string | null): Promise<QuickKey[]> {
    try {
      const rows = this.db
        .prepare('SELECT id, register_id, product_id, position FROM quick_keys WHERE register_id IS ? ORDER BY position')
        .all(registerId) as DbRow[];
      return rows.map(toQuickKey);
    } catch (error) {
      logger.error('Error listing quick keys:', error);
      throw new DatabaseError('Failed to list quick keys');
    }
  }

  /** Replaces one grid wholesale; array order becomes `position`. */
  async replaceQuickKeys(registerId: string | null, productIds: string[]): Promise<QuickKey[]> {
    try {
      this.db.transaction(() => {
        this.db.prepare('DELETE FROM quick_keys WHERE register_id IS ?').run(registerId);
        const insert = this.db.prepare('INSERT INTO quick_keys (id, register_id, product_id, position) VALUES (?, ?, ?, ?)');
        productIds.forEach((productId, position) => insert.run(crypto.randomUUID(), registerId, productId, position));
      })();
    } catch (error) {
      if ((error as { code?: string } | null)?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
        throw new ValidationError('Unknown product or register');
      }
      logger.error('Error saving quick keys:', error);
      throw new DatabaseError('Failed to save quick keys');
    }
    return this.listQuickKeys(registerId);
  }

  // Webhook subscriptions (admin)
  async listWebhookSubscriptions(): Promise<WebhookSubscription[]> {
    try {
      const rows = this.db
        .prepare(`SELECT ${WEBHOOK_SUB_COLS} FROM webhook_subscriptions ORDER BY created_at DESC`)
        .all(Date.now()) as DbRow[];
      return rows.map(toWebhookSubscription);
    } catch (error) {
      logger.error('Error listing webhook subscriptions:', error);
      throw new DatabaseError('Failed to list webhook subscriptions');
    }
  }

  private getWebhookSubscription(id: string): WebhookSubscription | null {
    const row = this.db
      .prepare(`SELECT ${WEBHOOK_SUB_COLS} FROM webhook_subscriptions WHERE id = ?`)
      .get(Date.now(), id) as DbRow | undefined;
    return row ? toWebhookSubscription(row) : null;
  }

  async createWebhookSubscription(
    url: string,
    secretEnc: string,
    events: string[],
    includeCustomerContact = true
  ): Promise<WebhookSubscription> {
    try {
      const id = crypto.randomUUID();
      this.db
        .prepare(
          'INSERT INTO webhook_subscriptions (id, url, secret_enc, events, created_at, include_customer_contact) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(id, url, secretEnc, JSON.stringify(events), Date.now(), includeCustomerContact ? 1 : 0);
      return this.getWebhookSubscription(id) as WebhookSubscription;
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
      this.db
        .prepare(
          `UPDATE webhook_subscriptions
           SET url = COALESCE(?, url), events = COALESCE(?, events), active = COALESCE(?, active),
               include_customer_contact = COALESCE(?, include_customer_contact)
           WHERE id = ?`
        )
        .run(
          patch.url ?? null,
          patch.events ? JSON.stringify(patch.events) : null,
          patch.active === undefined ? null : patch.active ? 1 : 0,
          patch.includeCustomerContact === undefined ? null : patch.includeCustomerContact ? 1 : 0,
          id
        );
      return this.getWebhookSubscription(id);
    } catch (error) {
      logger.error('Error updating webhook subscription:', error);
      throw new DatabaseError('Failed to update webhook subscription');
    }
  }

  async deleteWebhookSubscription(id: string): Promise<boolean> {
    try {
      return this.db.prepare('DELETE FROM webhook_subscriptions WHERE id = ?').run(id).changes > 0;
    } catch (error) {
      logger.error('Error deleting webhook subscription:', error);
      throw new DatabaseError('Failed to delete webhook subscription');
    }
  }

  /** The old secret keeps signing until `prevExpiresAt` (epoch ms). */
  async rotateWebhookSecret(id: string, secretEnc: string, prevExpiresAt: number): Promise<WebhookSubscription | null> {
    try {
      this.db
        .prepare(
          `UPDATE webhook_subscriptions
           SET secret_prev_enc = secret_enc, secret_prev_expires_at = ?, secret_enc = ? WHERE id = ?`
        )
        .run(prevExpiresAt, secretEnc, id);
      return this.getWebhookSubscription(id);
    } catch (error) {
      logger.error('Error rotating webhook secret:', error);
      throw new DatabaseError('Failed to rotate webhook secret');
    }
  }

  async listWebhookDeliveries(status: string | undefined, limit: number): Promise<WebhookDeliveryRow[]> {
    try {
      const rows = this.db
        .prepare(
          `SELECT d.id, d.event_id, e.event_type, d.subscription_id, d.status, d.attempts, d.next_attempt_at,
                  d.last_status_code, d.last_error, d.created_at
           FROM webhook_deliveries d JOIN outbox_events e ON e.id = d.event_id
           WHERE (? IS NULL OR d.status = ?)
           ORDER BY d.created_at DESC LIMIT ?`
        )
        .all(status ?? null, status ?? null, limit) as DbRow[];
      return rows.map((r) => ({
        id: r.id,
        eventId: r.event_id,
        eventType: r.event_type,
        subscriptionId: r.subscription_id,
        status: r.status,
        attempts: r.attempts,
        nextAttemptAt: r.next_attempt_at,
        lastStatusCode: r.last_status_code,
        lastError: r.last_error,
        createdAt: r.created_at,
      }));
    } catch (error) {
      logger.error('Error listing webhook deliveries:', error);
      throw new DatabaseError('Failed to list webhook deliveries');
    }
  }

  async redeliverWebhook(id: string): Promise<boolean> {
    try {
      return (
        this.db
          .prepare(
            `UPDATE webhook_deliveries SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL
             WHERE id = ?`
          )
          .run(Date.now(), id).changes > 0
      );
    } catch (error) {
      logger.error('Error redelivering webhook:', error);
      throw new DatabaseError('Failed to redeliver webhook');
    }
  }

  // Order Operations
  /**
   * Payments, and any store credit or gift card they spend, written on the caller's transaction so a
   * failure rolls the sale back with them. Shared by createOrder and payPickupOrder.
   */
  private applyPaymentsTx(
    orderId: string,
    inputs: unknown,
    ctx: { registerId?: unknown; giftCardActorId?: unknown; now: number }
  ): { payments: DbRow[]; giftCardsRedeemed: Array<{ id: string; last4: string; balanceCents: number }> } {
    const now = ctx.now;
    const payments: DbRow[] = [];
    const giftCardsRedeemed: Array<{ id: string; last4: string; balanceCents: number }> = [];
    if (Array.isArray(inputs)) {
      for (const payment of inputs as Array<Record<string, unknown>>) {
        if (payment.method === 'store_credit') {
          const redeemCents = toCents(Number(payment.amount));
          const redeemed = this.db
            .prepare(
              `UPDATE store_credits
               SET remaining_amount_cents = remaining_amount_cents - ?,
                   status = CASE WHEN remaining_amount_cents - ? <= 0 THEN 'used' ELSE status END,
                   used_at = CASE WHEN remaining_amount_cents - ? <= 0 THEN ? ELSE used_at END,
                   used_order_id = ?
               WHERE UPPER(code) = UPPER(?)
                 AND status = 'active'
                 AND remaining_amount_cents >= ?
                 AND (expires_at IS NULL OR expires_at > ?)`
            )
            .run(
              redeemCents, redeemCents, redeemCents, now,
              orderId, payment.reference, redeemCents, now
            );

          if (redeemed.changes === 0) {
            throw new ValidationError(
              'That store credit is not available for the amount requested'
            );
          }
        }

        if (payment.method === 'membership_credit') {
          // `reference` is the subscription id, bound by the route from the order's customer.
          this.spendMembershipCreditTx({
            subscriptionId: String(payment.reference),
            amountCents: toCents(Number(payment.amount)),
            orderId,
          });
        }

        if (payment.method === 'gift_card') {
          // Locks the card and re-reads its balance inside this transaction; a shortfall throws
          // and the whole sale (order, stock, ledger) rolls back. `reference` is the card id.
          const card = this.redeemGiftCardTx({
            cardId: String(payment.reference),
            amountCents: toCents(Number(payment.amount)),
            orderId: orderId,
            actorId: (ctx.giftCardActorId as string | null | undefined) ?? null,
            nowMs: now,
          });
          giftCardsRedeemed.push({ id: card.id, last4: card.last4, balanceCents: card.balanceCents });
        }

        const paymentId = crypto.randomUUID();
        this.db
          .prepare(
            `INSERT INTO payments (id, order_id, method, amount_cents, reference, created_at, register_id, tender_type_id, tender_name)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            paymentId,
            orderId,
            payment.method,
            toCents(Number(payment.amount)),
            payment.reference ?? null,
            now,
            ctx.registerId ?? null,
            payment.tenderTypeId ?? null,
            payment.tenderName ?? null
          );

        payments.push(
          mapPaymentRow(this.db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId) as DbRow)
        );
      }
    }
    return { payments, giftCardsRedeemed };
  }

  async createOrder(order: Record<string, unknown>): Promise<Record<string, unknown>> {
    // Built lazily (inside the caller's try) so a closed connection surfaces as DatabaseError.
    const transaction = () => this.db.transaction(() => {
      const campaign = order.campaignId ? this.campaignTag(String(order.campaignId)) : null;
      // Insert order
      const now = Date.now();
      const orderResult = this.db
        .prepare(
          `INSERT INTO orders (created_at, subtotal_cents, discount_total_cents, tax_total_cents, total_cents, payment_method, customer_email, customer_phone, card_transaction_id, card_auth_code, card_receipt, amount_tendered_cents, change_given_cents, register_id, cashier_user_id, drawer_session_id, override_by_user_id, tip_cents, tax_exempt_certificate, tax_exempt_reason, gift_card_sold_cents, org_id, external_source, external_id, customer_name, fulfillment_status, pickup_code, paid, external_paid_cents, price_mismatch, idempotency_key, offline_created_at, offline_price_diff_cents, donation_cents, campaign_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, '00000000-0000-0000-0000-000000000001'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          now,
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
          order.orgId ?? null,
          order.externalSource ?? null,
          order.externalId ?? null,
          order.customerName ?? null,
          order.fulfillmentStatus ?? null,
          order.pickupCode ?? null,
          order.paid === false ? 0 : 1,
          order.externalPaidCents ?? null,
          order.priceMismatch === true ? 1 : 0,
          order.idempotencyKey ?? null,
          order.offlineCreatedAt ?? null,
          order.offlinePriceDiffCents ?? null,
          Number(order.donationCents || 0),
          order.campaignId ?? null
        );

      const createdOrder = this.db
        .prepare('SELECT * FROM orders WHERE rowid = ?')
        .get(orderResult.lastInsertRowid) as any;

      // Insert order items and update stock
      const items = [];
      if (Array.isArray(order.items) && order.items.length > 0) {
        for (const item of order.items) {
          const itemResult = this.db
            .prepare(
              `INSERT INTO order_items 
               (order_id, product_id, variant_id, name_snapshot, size, color, quantity, unit_price_cents, line_discount_cents, line_total_cents, notes, tax_cents, tax_detail)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              createdOrder.id,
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
              item.taxDetail === undefined ? null : JSON.stringify(item.taxDetail)
            );

          const createdItem = this.db
            .prepare('SELECT * FROM order_items WHERE rowid = ?')
            .get(itemResult.lastInsertRowid) as any;

          const itemModifiers: OrderItemModifier[] = [];
          for (const m of (item.modifiers as OrderItemModifier[] | undefined) ?? []) {
            this.db
              .prepare(
                `INSERT INTO order_item_modifiers (id, order_item_id, option_id, name, price_delta_cents)
                 VALUES (?, ?, ?, ?, ?)`
              )
              .run(crypto.randomUUID(), createdItem.id, m.optionId, m.name, toCents(m.priceDelta));
            itemModifiers.push(m);
          }
          items.push({ ...mapOrderItemRow(createdItem), modifiers: itemModifiers });

          // Update variant stock if variantId is provided (a gift card line has no stock)
          if (item.variantId && item.productId !== GIFT_CARD_LINE_ID && item.productId !== DONATION_LINE_ID) {
            // Conditional for the same reason as the Postgres adapter: clamping
            // at zero reported success on an oversell instead of failing.
            const stockResult = this.db
              .prepare(
                `UPDATE product_variants 
                 SET stock = stock - ?
                 WHERE id = ? AND stock >= ?`
              )
              .run(item.quantity, item.variantId, item.quantity);

            if (stockResult.changes === 0) {
              throw new ValidationError(
                `Not enough stock for "${item.nameSnapshot ?? item.productId}"`
              );
            }
          }
        }
      }

      for (const t of (order.taxLines as OrderTaxLineInput[] | undefined) ?? []) {
        this.db
          .prepare(
            `INSERT INTO order_tax_lines (order_id, rate_id, name, rate_bps, taxable_cents, tax_cents)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(createdOrder.id, t.rateId, t.name, t.rateBps, t.taxableCents, t.taxCents);
      }

      const { payments, giftCardsRedeemed } = this.applyPaymentsTx(createdOrder.id, order.payments, {
        registerId: order.registerId,
        giftCardActorId: order.giftCardActorId,
        now,
      });

      // Points spent on this sale are debited in the same transaction: a balance another register already
      // spent makes this throw and the whole sale rolls back, so a discount is never given without a debit.
      const redemption = order.loyaltyRedemption as { customerId: string; points: number; discountCents: number } | undefined;
      if (redemption) {
        this.applyLoyaltyPointsTx({
          customerId: redemption.customerId,
          type: 'redeem',
          points: -redemption.points,
          orderId: createdOrder.id,
          description: 'Redeemed at checkout',
          orderTotalCents: toCents(Number(order.total ?? 0)),
          discountCents: redemption.discountCents,
          actorId: (order.loyaltyActorId as string | null | undefined) ?? null,
        });
      }

      const membershipUse = (order.membershipUse as BenefitUse[] | undefined) ?? [];
      for (const use of membershipUse) this.recordBenefitUseTx(use);
      // Kept on the order so a return knows which units were free.
      if (membershipUse.length > 0) {
        this.db.prepare('UPDATE orders SET membership_use = ? WHERE id = ?').run(JSON.stringify(membershipUse), createdOrder.id);
      }

      // Cards sold in this order are issued in the same transaction, so a paid sale always has its card.
      const giftCardsIssued = ((order.giftCardsToIssue as NewGiftCard[] | undefined) ?? []).map((sale) => {
        const card = this.issueGiftCardTx({ ...sale, orderId: createdOrder.id });
        return { id: card.id, last4: card.last4, amountCents: sale.amountCents, expiresAt: card.expiresAt };
      });

      const created = {
        ...mapOrderRow(createdOrder),
        items,
        payments,
        giftCardsRedeemed,
        giftCardsIssued,
        campaign,
      };
      this.insertOutboxEvent('order.created', withOrderCreatedData(created));
      return created;
    });

    try {
      return transaction()();
    } catch (error) {
      // A stock, gift card or other caller-facing conflict stays a 4xx.
      if (isDuplicateExternalOrder(error)) {
        throw new ConflictError('That external order was already received', DUPLICATE_EXTERNAL_ORDER);
      }
      if (isDuplicateIdempotencyKey(error)) {
        throw new ConflictError('That sale was already received', DUPLICATE_IDEMPOTENCY_KEY);
      }
      if (error instanceof AppError) throw error;

      logger.error('Error creating order:', error);
      throw new DatabaseError('Failed to create order');
    }
  }

  /** The order a till already created under this idempotency key, or null (the unique index makes it at most one). */
  async getOrderByIdempotencyKey(orgId: string, key: string): Promise<any | null> {
    try {
      const row = this.db
        .prepare('SELECT id FROM orders WHERE org_id = ? AND idempotency_key = ?')
        .get(orgId, key) as { id: string } | undefined;
      return row ? await this.getOrderById(row.id) : null;
    } catch (error) {
      logger.error('Error trying to get order by idempotency key:', error);
      throw new DatabaseError('Failed to get order by idempotency key');
    }
  }

  /** The order an inbound sender already created under this id, or null (the unique index makes it at most one). */
  async getOrderByExternalId(orgId: string, source: string, externalId: string): Promise<any | null> {
    try {
      const row = this.db
        .prepare('SELECT id FROM orders WHERE org_id = ? AND external_source = ? AND external_id = ?')
        .get(orgId, source, externalId) as { id: string } | undefined;
      return row ? await this.getOrderById(row.id) : null;
    } catch (error) {
      logger.error('Error trying to get order by external id:', error);
      throw new DatabaseError('Failed to get order by external id');
    }
  }

  /** Ids of pickup orders in these states (newest first), narrowed to a search when one is given. The caller loads each. */
  async findPickupOrderIds(statuses: string[], search: PickupSearch | null, limit: number): Promise<string[]> {
    try {
      const marks = statuses.map(() => '?').join(',');
      const match = search ? "AND (pickup_code = ? OR LOWER(customer_name) LIKE ? ESCAPE '\\' OR customer_phone LIKE ? ESCAPE '\\')" : '';
      const args = search ? [search.code, search.namePattern, search.phonePattern] : [];
      const rows = this.db
        .prepare(`SELECT id FROM orders WHERE fulfillment_status IN (${marks}) ${match} ORDER BY created_at DESC LIMIT ?`)
        .all(...statuses, ...args, limit) as DbRow[];
      return rows.map((r) => r.id);
    } catch (error) {
      logger.error('Error finding pickup orders:', error);
      throw new DatabaseError('Failed to find pickup orders');
    }
  }

  /** Moves an order between fulfillment states and queues `order.status_changed` in the same transaction; refuses if it is no longer in `from`. */
  async transitionFulfillment(id: string, from: string, to: string): Promise<void> {
    try {
      this.db.transaction(() => {
        const moved = this.db
          .prepare('UPDATE orders SET fulfillment_status = ? WHERE id = ? AND fulfillment_status = ?')
          .run(to, id, from);
        if (moved.changes === 0) throw new ConflictError('This order was changed by someone else; reload and try again');
        const row = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as DbRow;
        this.insertOutboxEvent('order.status_changed', statusChangedPayload(row, from, to));
      })();
    } catch (error) {
      if (error instanceof AppError) throw error;
      logger.error('Error changing fulfillment status:', error);
      throw new DatabaseError('Failed to change fulfillment status');
    }
  }

  /** Takes the one cancel claim on a not-yet-handed-over order; false when another request holds a fresh claim or the order is not cancellable. */
  async claimPickupCancel(id: string, now: number): Promise<boolean> {
    try {
      const marks = CANCELLABLE_STATUSES.map(() => '?').join(', ');
      const claimed = this.db
        .prepare(
          `UPDATE orders SET cancel_claimed_at = ?
           WHERE id = ? AND fulfillment_status IN (${marks}) AND (cancel_claimed_at IS NULL OR cancel_claimed_at < ?)`
        )
        .run(now, id, ...CANCELLABLE_STATUSES, now - CANCEL_CLAIM_STALE_MS);
      return claimed.changes === 1;
    } catch (error) {
      logger.error('Error claiming pickup cancel:', error);
      throw new DatabaseError('Failed to cancel the order');
    }
  }

  /** Gives the claim back after a refund failed, so the cancel can be retried straight away. */
  async releasePickupCancel(id: string): Promise<void> {
    try {
      this.db.prepare("UPDATE orders SET cancel_claimed_at = NULL WHERE id = ? AND fulfillment_status != 'CANCELED'").run(id);
    } catch (error) {
      logger.error('Error releasing pickup cancel:', error);
      throw new DatabaseError('Failed to release the cancel claim');
    }
  }

  /** Under the claim: marks the order CANCELED, puts its stock back and queues order.status_changed saying who refunds, atomically. */
  async completePickupCancel(id: string, refund: CancelRefund): Promise<void> {
    try {
      this.db.transaction(() => {
        const before = this.db.prepare('SELECT * FROM orders WHERE id = ? AND cancel_claimed_at IS NOT NULL').get(id) as DbRow | undefined;
        const from = String(before?.fulfillment_status);
        if (!before || !(CANCELLABLE_STATUSES as readonly string[]).includes(from)) {
          throw new ConflictError('This order can no longer be cancelled');
        }
        this.db.prepare("UPDATE orders SET fulfillment_status = 'CANCELED' WHERE id = ?").run(id);
        const items = this.db.prepare('SELECT product_id, variant_id, quantity FROM order_items WHERE order_id = ?').all(id) as DbRow[];
        for (const item of items) {
          if (item.variant_id && item.product_id !== GIFT_CARD_LINE_ID) {
            this.db.prepare('UPDATE product_variants SET stock = stock + ? WHERE id = ?').run(item.quantity, item.variant_id);
          }
        }
        this.insertOutboxEvent('order.status_changed', statusChangedPayload(before, from, 'CANCELED', { refund }));
      })();
    } catch (error) {
      if (error instanceof AppError) throw error;
      logger.error('Error completing pickup cancel:', error);
      throw new DatabaseError('Failed to cancel the order');
    }
  }

  /** Records tender against an unpaid inbound order and marks it paid, atomically; refuses an order that is already paid. */
  async payPickupOrder(id: string, input: PickupPaymentInput): Promise<void> {
    try {
      this.db.transaction(() => {
        const marked = this.db
          .prepare(
            `UPDATE orders SET paid = 1, payment_method = ?, amount_tendered_cents = ?, change_given_cents = ?,
                    register_id = ?, cashier_user_id = ?, drawer_session_id = ?
             WHERE id = ? AND paid = 0 AND fulfillment_status IS NOT NULL AND cancel_claimed_at IS NULL`
          )
          .run(
            input.paymentMethod,
            toCentsOrNull(input.amountTendered),
            toCentsOrNull(input.changeGiven),
            input.registerId,
            input.cashierUserId ?? null,
            input.drawerSessionId,
            id
          );
        if (marked.changes === 0) throw new ConflictError('This order is already paid');
        this.applyPaymentsTx(id, input.payments, { registerId: input.registerId, giftCardActorId: input.giftCardActorId, now: Date.now() });
      })();
    } catch (error) {
      if (error instanceof AppError) throw error;
      logger.error('Error paying pickup order:', error);
      throw new DatabaseError('Failed to record payment');
    }
  }

  /** Enabled variants with this exact SKU; two or more means the SKU is ambiguous and the caller must refuse it. */
  async findVariantsBySku(sku: string): Promise<Array<{ productId: string; variantId: string }>> {
    try {
      const rows = this.db
        .prepare('SELECT id, product_id FROM product_variants WHERE sku = ? AND enabled != 0 LIMIT 2')
        .all(sku) as DbRow[];
      return rows.map((r) => ({ productId: r.product_id, variantId: r.id }));
    } catch (error) {
      logger.error('Error trying to find variants by sku:', error);
      throw new DatabaseError('Failed to find variants by sku');
    }
  }

  async getAllOrders(): Promise<DbRow[]> {
    try {
      const orders = this.db
        .prepare('SELECT * FROM orders ORDER BY created_at DESC')
        .all() as DbRow[];

      // Get all order items
      const itemsMap = new Map<string, unknown[]>();
      const orderIds = orders.map(o => o.id);
      
      if (orderIds.length > 0) {
        const placeholders = orderIds.map(() => '?').join(',');
        const items = this.db
          .prepare(`SELECT * FROM order_items WHERE order_id IN (${placeholders})`)
          .all(...orderIds) as DbRow[];
        
        // Group items by order_id
        items.forEach((item) => {
          const orderId = item.order_id;
          if (!itemsMap.has(orderId)) {
            itemsMap.set(orderId, []);
          }
          itemsMap.get(orderId)!.push(mapOrderItemRow(item));
        });
      }

      return orders.map((order) => ({
        ...mapOrderRow(order),
        items: itemsMap.get(order.id) || [],
      }));
    } catch (error) {
      logger.error('Error getting all orders:', error);
      throw new DatabaseError('Failed to get orders');
    }
  }

  async getOrderById(id: string): Promise<any | null> {
    try {
      const order = this.db
        // Joined so a receipt can name the till and the cashier rather than
        // print two UUIDs. LEFT JOINs: an order predating registers, or one
        // rung before PIN sign-in existed, still has to render.
        .prepare(
          `SELECT o.*,
                  r.display_code AS register_display_code,
                  u.name AS cashier_name
           FROM orders o
           LEFT JOIN registers r ON r.id = o.register_id
           LEFT JOIN users u ON u.id = o.cashier_user_id
           WHERE o.id = ?`
        )
        .get(id) as any;

      if (!order) {
        return null;
      }

      const items = this.db
        .prepare('SELECT * FROM order_items WHERE order_id = ?')
        .all(id) as DbRow[];

      // See the Postgres adapter: a receipt needs the tender breakdown, not just
      // the 'Split' summary.
      const payments = this.db
        .prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY created_at')
        .all(id) as DbRow[];

      const taxLines = this.db
        .prepare('SELECT * FROM order_tax_lines WHERE order_id = ? AND return_id IS NULL ORDER BY name, rate_bps')
        .all(id) as DbRow[];

      const modifiers = this.db
        .prepare(
          `SELECT * FROM order_item_modifiers WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ?) ORDER BY name, id`
        )
        .all(id) as DbRow[];

      return {
        ...mapOrderRow(order),
        items: items.map((item) => ({
          ...mapOrderItemRow(item),
          modifiers: modifiers.filter((m) => m.order_item_id === item.id).map(mapOrderItemModifierRow),
        })),
        payments: payments.map(mapPaymentRow),
        taxLines: taxLines.map(mapOrderTaxLineRow),
      };
    } catch (error) {
      logger.error('Error getting order by ID:', error);
      throw new DatabaseError('Failed to get order');
    }
  }

  // Customer Operations
  async getAllCustomers(): Promise<DbRow[]> {
    try {
      const customers = this.db
        .prepare('SELECT * FROM customers ORDER BY name ASC')
        .all() as DbRow[];

      return customers.map((c) => ({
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
        createdAt: c.created_at,
        updatedAt: c.updated_at,
      }));
    } catch (error) {
      logger.error('Error getting all customers:', error);
      throw new DatabaseError('Failed to get customers');
    }
  }

  async createCustomer(customer: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const now = Date.now();
      const result = this.db
        .prepare(
          `INSERT INTO customers (name, org, email, phone, address, city, state, zip, country, notes, tax_exempt_certificate, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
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
          now,
          now
        );

      const created = this.db
        .prepare('SELECT * FROM customers WHERE rowid = ?')
        .get(result.lastInsertRowid) as any;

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
        createdAt: created.created_at,
        updatedAt: created.updated_at,
      };
    } catch (error) {
      logger.error('Error creating customer:', error);
      throw new DatabaseError('Failed to create customer');
    }
  }

  async getCustomerById(id: string): Promise<any | null> {
    try {
      const c = this.db
        .prepare('SELECT * FROM customers WHERE id = ?')
        .get(id) as any;

      if (!c) {
        return null;
      }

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
        createdAt: c.created_at,
        updatedAt: c.updated_at,
      };
    } catch (error) {
      logger.error('Error getting customer by ID:', error);
      throw new DatabaseError('Failed to get customer');
    }
  }

  async updateCustomer(id: string, customer: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    try {
      const existing = this.db
        .prepare('SELECT * FROM customers WHERE id = ?')
        .get(id) as any;

      if (!existing) {
        return null;
      }

      const now = Date.now();
      this.db
        .prepare(
          `UPDATE customers SET 
             name = COALESCE(?, name),
             org = COALESCE(?, org),
             email = COALESCE(?, email),
             phone = COALESCE(?, phone),
             address = COALESCE(?, address),
             city = COALESCE(?, city),
             state = COALESCE(?, state),
             zip = COALESCE(?, zip),
             country = COALESCE(?, country),
             notes = COALESCE(?, notes),
             tax_exempt_certificate = COALESCE(?, tax_exempt_certificate),
             updated_at = ?
           WHERE id = ?`
        )
        .run(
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
          now,
          id
        );

      const c = this.db
        .prepare('SELECT * FROM customers WHERE id = ?')
        .get(id) as any;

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
        createdAt: c.created_at,
        updatedAt: c.updated_at,
      };
    } catch (error) {
      logger.error('Error updating customer:', error);
      throw new DatabaseError('Failed to update customer');
    }
  }

  async deleteCustomer(id: string): Promise<boolean> {
    try {
      const result = this.db
        .prepare('DELETE FROM customers WHERE id = ?')
        .run(id);
      return result.changes > 0;
    } catch (error) {
      logger.error('Error deleting customer:', error);
      throw new DatabaseError('Failed to delete customer');
    }
  }

  async archiveCustomer(id: string, archivedBy: string, reason?: string): Promise<boolean> {
    // Built lazily (inside the caller's try) so a closed connection surfaces as DatabaseError.
    const transaction = () => this.db.transaction(() => {
      // Get customer data
      const customer = this.db
        .prepare('SELECT * FROM customers WHERE id = ?')
        .get(id) as any;

      if (!customer) {
        return false;
      }

      // Insert into archived_customers
      this.db.prepare(
        `INSERT INTO archived_customers 
         (id, name, email, phone, organization, address, city, state, zip, country, notes, 
          created_at, updated_at, archived_by, archive_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        customer.id, customer.name, customer.email, customer.phone, customer.org,
        customer.address, customer.city, customer.state, customer.zip, customer.country,
        customer.notes, customer.created_at, customer.updated_at, archivedBy, reason || null
      );

      // Archive associated quotes
      const quotes = this.db
        .prepare('SELECT * FROM quotes WHERE customer_id = ?')
        .all(id) as DbRow[];

      for (const quote of quotes) {
        // Line items live in their own table; fold them into the archive's `items` JSON.
        const items = this.db.prepare('SELECT * FROM quote_items WHERE quote_id = ?').all(quote.id);
        this.db.prepare(
          `INSERT INTO archived_quotes
           (id, customer_id, status, items, subtotal_cents, tax_cents, total_cents, notes, valid_until, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          quote.id, quote.customer_id, quote.status, JSON.stringify(items),
          quote.subtotal_cents, quote.tax_total_cents, quote.total_cents, quote.notes,
          quote.expires_at, quote.created_at
        );
      }

      // Orders are left alone (as in PostgresAdapter): they are the sales ledger and
      // carry customer_email as a snapshot, so they survive the customer row.

      // Delete from original tables
      this.db.prepare('DELETE FROM quote_items WHERE quote_id IN (SELECT id FROM quotes WHERE customer_id = ?)').run(id);
      this.db.prepare('DELETE FROM quotes WHERE customer_id = ?').run(id);
      // Returns, store credit and discount usage are ledger rows like orders: keep them, unlinked.
      // Loyalty accounts belong to the person and have no archive table, so they go with them.
      this.db.prepare('UPDATE returns SET customer_id = NULL WHERE customer_id = ?').run(id);
      this.db.prepare('UPDATE store_credits SET customer_id = NULL WHERE customer_id = ?').run(id);
      this.db.prepare('UPDATE discount_usage SET customer_id = NULL WHERE customer_id = ?').run(id);
      this.db.prepare(
        'DELETE FROM loyalty_transactions WHERE customer_loyalty_id IN (SELECT id FROM customer_loyalty WHERE customer_id = ?)'
      ).run(id);
      this.db.prepare('DELETE FROM customer_loyalty WHERE customer_id = ?').run(id);
      this.db.prepare('DELETE FROM customers WHERE id = ?').run(id);

      return true;
    });

    try {
      const result = transaction()();
      if (result) {
        logger.info(`Customer ${id} archived successfully`);
      }
      return result;
    } catch (error) {
      logger.error('Error archiving customer:', error);
      throw new DatabaseError('Failed to archive customer');
    }
  }

  async permanentDeleteCustomer(id: string): Promise<boolean> {
    // Built lazily (inside the caller's try) so a closed connection surfaces as DatabaseError.
    const transaction = () => this.db.transaction(() => {
      // Check if customer exists and get their email (needed for orders lookup)
      const customer = this.db
        .prepare('SELECT id, email FROM customers WHERE id = ?')
        .get(id) as { id: string; email: string | null } | undefined;

      if (!customer) {
        return false;
      }

      const customerEmail = customer.email;

      // Get all return IDs for this customer (returns has customer_id)
      const returnIds = this.db.prepare('SELECT id FROM returns WHERE customer_id = ?').all(id) as { id: string }[];
      
      // Get all order IDs for this customer (orders uses customer_email, not customer_id)
      const orderIds = customerEmail
        ? this.db.prepare('SELECT id FROM orders WHERE customer_email = ?').all(customerEmail) as { id: string }[]
        : [];

      // Delete all related records first (order matters due to foreign keys)
      // 1. Delete refund_transactions and receipt_emails by return_id or order_id
      for (const ret of returnIds) {
        this.db.prepare('DELETE FROM refund_transactions WHERE return_id = ?').run(ret.id);
        this.db.prepare('DELETE FROM receipt_emails WHERE return_id = ?').run(ret.id);
      }
      for (const ord of orderIds) {
        this.db.prepare('DELETE FROM refund_transactions WHERE order_id = ?').run(ord.id);
        this.db.prepare('DELETE FROM receipt_emails WHERE order_id = ?').run(ord.id);
        // Delete discount_usage and loyalty_transactions for these orders
        this.db.prepare('DELETE FROM discount_usage WHERE order_id = ?').run(ord.id);
        this.db.prepare('DELETE FROM loyalty_transactions WHERE order_id = ?').run(ord.id);
        // Delete store credits that were used on these orders
        this.db.prepare('DELETE FROM store_credits WHERE used_order_id = ?').run(ord.id);
      }
      
      // 2. Delete store_credits (has customer_id directly and return_id)
      this.db.prepare('DELETE FROM store_credits WHERE customer_id = ?').run(id);
      for (const ret of returnIds) {
        this.db.prepare('DELETE FROM store_credits WHERE return_id = ?').run(ret.id);
      }
      
      // 3. Delete returns (return_items cascade automatically)
      this.db.prepare('DELETE FROM returns WHERE customer_id = ?').run(id);
      
      // 4. Delete quotes (has customer_id)
      this.db.prepare('DELETE FROM quotes WHERE customer_id = ?').run(id);
      
      // 5. Delete orders (uses customer_email) - order_items cascade automatically
      if (customerEmail) {
        this.db.prepare('DELETE FROM orders WHERE customer_email = ?').run(customerEmail);
      }

      // 6. Discount usage and loyalty accounts linked to the customer directly, not through an order
      this.db.prepare('DELETE FROM discount_usage WHERE customer_id = ?').run(id);
      this.db.prepare(
        'DELETE FROM loyalty_transactions WHERE customer_loyalty_id IN (SELECT id FROM customer_loyalty WHERE customer_id = ?)'
      ).run(id);
      this.db.prepare('DELETE FROM customer_loyalty WHERE customer_id = ?').run(id);

      // 7. Finally delete the customer
      this.db.prepare('DELETE FROM customers WHERE id = ?').run(id);

      return true;
    });

    try {
      const result = transaction()();
      if (result) {
        logger.info(`Customer ${id} permanently deleted`);
      }
      return result;
    } catch (error) {
      logger.error('Error permanently deleting customer:', error);
      throw new DatabaseError('Failed to permanently delete customer');
    }
  }

  close(): void {
    this.db.close();
    logger.info('SQLite connection closed');
  }

  // ===== Gift cards =====
  // The balance is always the ledger sum. Writes run in a better-sqlite3 transaction opened with
  // BEGIN IMMEDIATE (the write lock is taken up front, so no other writer can slip a redemption
  // between the balance read and the ledger insert) and re-read the sum inside it.

  private giftCardTransaction<T>(what: string, fn: () => T): T {
    try {
      return this.db.transaction(fn).immediate();
    } catch (error) {
      if (error instanceof AppError) throw error;
      logger.error(`Error in ${what}:`, error);
      throw new DatabaseError(`Failed to ${what}`);
    }
  }

  private lockGiftCard(id: string): GiftCardRef {
    const r = this.db.prepare('SELECT id, last4, status, expires_at FROM gift_cards WHERE id = ?').get(id) as DbRow | undefined;
    if (!r) throw new NotFoundError('Gift card');
    return toGiftCardRef(r);
  }

  private giftCardLedgerSum(id: string): number {
    const r = this.db
      .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS balance FROM gift_card_ledger WHERE gift_card_id = ?')
      .get(id) as DbRow;
    return Number(r.balance);
  }

  private insertGiftCardLedger(
    id: string,
    kind: GiftCardLedgerKind,
    amountCents: number,
    orderId: string | null,
    actorId: string | null
  ): void {
    this.db
      .prepare(
        'INSERT INTO gift_card_ledger (id, gift_card_id, kind, amount_cents, order_id, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(crypto.randomUUID(), id, kind, amountCents, orderId, actorId, Date.now());
  }

  private readGiftCard(id: string): GiftCard {
    return toGiftCard(this.db.prepare(`${GIFT_CARD_SELECT} WHERE c.id = ?`).get(id) as DbRow);
  }

  async getGiftCard(id: string): Promise<GiftCard | null> {
    try {
      const r = this.db.prepare(`${GIFT_CARD_SELECT} WHERE c.id = ?`).get(id) as DbRow | undefined;
      return r ? toGiftCard(r) : null;
    } catch (error) {
      logger.error('Error reading gift card:', error);
      throw new DatabaseError('Failed to read gift card');
    }
  }

  async findGiftCardByHash(codeHash: string): Promise<GiftCard | null> {
    try {
      const r = this.db.prepare(`${GIFT_CARD_SELECT} WHERE c.code_hash = ?`).get(codeHash) as DbRow | undefined;
      return r ? toGiftCard(r) : null;
    } catch (error) {
      logger.error('Error finding gift card:', error);
      throw new DatabaseError('Failed to find gift card');
    }
  }

  /** Issue on the caller's open transaction (createOrder, for a card sold in a sale). */
  issueGiftCardTx(input: NewGiftCard): GiftCard {
    assertPositiveCents(input.amountCents);
    const id = crypto.randomUUID();
    this.db
      .prepare('INSERT INTO gift_cards (id, code_hash, last4, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, input.codeHash, input.last4, input.expiresAt, Date.now());
    this.insertGiftCardLedger(id, 'issue', input.amountCents, input.orderId ?? null, input.actorId);
    const card = this.readGiftCard(id);
    this.insertOutboxEvent(
      'gift_card.issued',
      giftCardEventPayload(card, { amountCents: input.amountCents, orderId: input.orderId ?? null })
    );
    return card;
  }

  async createGiftCard(input: NewGiftCard): Promise<GiftCard> {
    return this.giftCardTransaction('issue gift card', () => this.issueGiftCardTx(input));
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
    return this.giftCardTransaction('refund to gift card', () => {
      const paid = this.db
        .prepare(
          `SELECT reference AS card_id, SUM(amount_cents) AS paid FROM payments
           WHERE order_id = ? AND method = 'gift_card' GROUP BY reference ORDER BY MIN(created_at), reference`
        )
        .all(orderId) as DbRow[];
      const capacities = paid.map((row) => {
        const back = this.db
          .prepare(
            `SELECT COALESCE(SUM(amount_cents), 0) AS back FROM gift_card_ledger
             WHERE gift_card_id = ? AND order_id = ? AND kind = 'adjust' AND amount_cents > 0`
          )
          .get(row.card_id, orderId) as DbRow;
        return { cardId: String(row.card_id), capacityCents: Number(row.paid) - Number(back.back) };
      });
      return allocateRefund(capacities, amountCents).map((part) => {
        const ref = this.lockGiftCard(part.cardId);
        assertSpendable(ref, nowMs);
        this.insertGiftCardLedger(part.cardId, 'adjust', part.amountCents, orderId, actorId);
        return { cardId: part.cardId, last4: ref.last4, amountCents: part.amountCents };
      });
    });
  }

  async reloadGiftCard(id: string, amountCents: number, actorId: string | null, nowMs: number): Promise<GiftCard> {
    assertPositiveCents(amountCents);
    return this.giftCardTransaction('reload gift card', () => {
      assertSpendable(this.lockGiftCard(id), nowMs);
      this.insertGiftCardLedger(id, 'reload', amountCents, null, actorId);
      return this.readGiftCard(id);
    });
  }

  /**
   * Redeem on the caller's open transaction (T-20 calls this from inside createOrder's
   * `this.db.transaction`, which makes this part of the sale). Synchronous like the rest of that
   * transaction. Re-reads the balance and refuses to go below zero.
   */
  redeemGiftCardTx(input: GiftCardRedemption): GiftCard {
    assertPositiveCents(input.amountCents);
    assertSpendable(this.lockGiftCard(input.cardId), input.nowMs);
    assertCovers(this.giftCardLedgerSum(input.cardId), input.amountCents);
    this.insertGiftCardLedger(input.cardId, 'redeem', -input.amountCents, input.orderId, input.actorId);
    const card = this.readGiftCard(input.cardId);
    this.insertOutboxEvent(
      'gift_card.redeemed',
      giftCardEventPayload(card, { amountCents: input.amountCents, orderId: input.orderId })
    );
    return card;
  }

  async redeemGiftCard(input: GiftCardRedemption): Promise<GiftCard> {
    return this.giftCardTransaction('redeem gift card', () => this.redeemGiftCardTx(input));
  }

  /** Only a card nobody has redeemed against; writes a `void` row for what is left. */
  async voidGiftCard(id: string, actorId: string | null): Promise<GiftCard> {
    return this.giftCardTransaction('void gift card', () => {
      const ref = this.lockGiftCard(id);
      if (ref.status !== 'active') throw new ConflictError(`This gift card is ${ref.status}`, 'GIFT_CARD_NOT_ACTIVE');
      const redeemed = this.db
        .prepare("SELECT 1 FROM gift_card_ledger WHERE gift_card_id = ? AND kind = 'redeem' LIMIT 1")
        .get(id);
      if (redeemed) throw new ConflictError('A gift card that has been redeemed cannot be voided', 'GIFT_CARD_REDEEMED');
      const balance = this.giftCardLedgerSum(id);
      if (balance > 0) this.insertGiftCardLedger(id, 'void', -balance, null, actorId);
      this.db.prepare("UPDATE gift_cards SET status = 'void' WHERE id = ?").run(id);
      const card = this.readGiftCard(id);
      this.insertOutboxEvent('gift_card.voided', giftCardEventPayload(card, { voidedCents: balance }));
      return card;
    });
  }

  /** Writes an `expire` row for the remaining balance of every active card past its date. */
  async expireGiftCards(nowMs: number): Promise<number> {
    return this.giftCardTransaction('expire gift cards', () => {
      const due = this.db
        .prepare("SELECT id FROM gift_cards WHERE status = 'active' AND expires_at <= ?")
        .all(nowMs) as DbRow[];
      for (const row of due) {
        const balance = this.giftCardLedgerSum(row.id);
        if (balance > 0) this.insertGiftCardLedger(row.id, 'expire', -balance, null, null);
        this.db.prepare("UPDATE gift_cards SET status = 'expired' WHERE id = ?").run(row.id);
      }
      return due.length;
    });
  }

  /** Outstanding liability at `range.to` (every ledger row up to then) and per-kind movement in the range. */
  async getGiftCardLiability(range: ReportRange): Promise<GiftCardLiabilityCents> {
    try {
      const outstanding = this.db
        .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM gift_card_ledger WHERE created_at <= ?')
        .get(range.to) as DbRow;
      const rows = this.db
        .prepare(
          `SELECT kind, COALESCE(SUM(amount_cents), 0) AS total FROM gift_card_ledger
           WHERE created_at >= ? AND created_at <= ? GROUP BY kind`
        )
        .all(range.from, range.to) as DbRow[];
      return liabilityFromSums(
        Number(outstanding.total),
        Object.fromEntries(rows.map((r) => [String(r.kind), Number(r.total)]))
      );
    } catch (error) {
      logger.error('Error getting gift card liability:', error);
      throw new DatabaseError('Failed to get gift card liability');
    }
  }

  async listGiftCards(limit: number, offset: number): Promise<{ cards: GiftCard[]; total: number }> {
    try {
      const rows = this.db
        .prepare(`${GIFT_CARD_SELECT} ORDER BY c.created_at DESC, c.id LIMIT ? OFFSET ?`)
        .all(limit, offset) as DbRow[];
      const total = this.db.prepare('SELECT COUNT(*) AS n FROM gift_cards').get() as DbRow;
      return { cards: rows.map(toGiftCard), total: Number(total.n) };
    } catch (error) {
      logger.error('Error listing gift cards:', error);
      throw new DatabaseError('Failed to list gift cards');
    }
  }

  // ---- Loyalty (T-26). Rules live in loyaltyLedger.ts so both adapters agree. ----

  async getLoyaltyProgram(): Promise<LoyaltyProgram | null> {
    try {
      const r = this.db.prepare(`${LOYALTY_PROGRAM_SELECT} WHERE is_active = 1 ORDER BY created_at LIMIT 1`).get() as DbRow | undefined;
      return r ? toLoyaltyProgram(r) : null;
    } catch (error) {
      logger.error('Error reading loyalty program:', error);
      throw new DatabaseError('Failed to read loyalty program');
    }
  }

  /** One program per store: updates the active one, or creates it. */
  async saveLoyaltyProgram(input: LoyaltyProgramInput): Promise<LoyaltyProgram> {
    return this.giftCardTransaction('save loyalty program', () => {
      const values = [input.name, input.description ?? null, input.pointsPerDollar, input.pointsRedemptionRate, input.minPointsRedemption, JSON.stringify(input.tiers)];
      const existing = this.db.prepare('SELECT id FROM loyalty_programs WHERE is_active = 1 ORDER BY created_at LIMIT 1').get() as DbRow | undefined;
      const id = existing ? String(existing.id) : crypto.randomUUID();
      if (existing) {
        this.db
          .prepare(
            `UPDATE loyalty_programs SET name = ?, description = ?, points_per_dollar = ?, points_redemption_rate = ?,
               min_points_redemption = ?, tiers = ?, updated_at = ? WHERE id = ?`
          )
          .run(...values, Date.now(), id);
      } else {
        this.db
          .prepare(
            `INSERT INTO loyalty_programs (id, name, description, points_per_dollar, points_redemption_rate, min_points_redemption, tiers, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(id, ...values, Date.now(), Date.now());
      }
      return toLoyaltyProgram(this.db.prepare(`${LOYALTY_PROGRAM_SELECT} WHERE id = ?`).get(id) as DbRow);
    });
  }

  async getLoyaltyAccount(customerId: string): Promise<LoyaltyAccount | null> {
    try {
      const r = this.db
        .prepare(
          `SELECT cl.customer_id, cl.program_id, cl.current_points, cl.lifetime_points, cl.current_tier, cl.last_earn_at AS last_earn_ms
             FROM customer_loyalty cl JOIN loyalty_programs p ON p.id = cl.program_id
            WHERE cl.customer_id = ? AND p.is_active = 1 ORDER BY p.created_at LIMIT 1`
        )
        .get(customerId) as DbRow | undefined;
      return r ? toLoyaltyAccount(r) : null;
    } catch (error) {
      logger.error('Error reading loyalty account:', error);
      throw new DatabaseError('Failed to read loyalty account');
    }
  }

  /** Posts one signed change atomically (an immediate transaction), so a balance can never go negative. */
  async applyLoyaltyPoints(change: LoyaltyPointsChange): Promise<LoyaltyBalance> {
    return this.giftCardTransaction('apply loyalty points', () => this.applyLoyaltyPointsTx(change));
  }

  /** On the caller's open transaction (createOrder, for points spent in a sale); a shortfall throws a 409. */
  applyLoyaltyPointsTx(change: LoyaltyPointsChange): LoyaltyBalance {
    {
      const programRow = this.db.prepare(`${LOYALTY_PROGRAM_SELECT} WHERE is_active = 1 ORDER BY created_at LIMIT 1`).get() as DbRow | undefined;
      if (!programRow) throw new ConflictError('No loyalty program is set up', 'LOYALTY_NO_PROGRAM');
      const program = toLoyaltyProgram(programRow);
      const now = Date.now();
      this.db
        .prepare('INSERT OR IGNORE INTO customer_loyalty (id, customer_id, program_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), change.customerId, program.id, now, now);
      const acct = this.db
        .prepare('SELECT id, current_points, lifetime_points FROM customer_loyalty WHERE customer_id = ? AND program_id = ?')
        .get(change.customerId, program.id) as DbRow;
      const next = planLoyaltyChange(
        program,
        { points: Number(acct.current_points), lifetimePoints: Number(acct.lifetime_points) },
        change
      );
      this.db
        .prepare(
          `UPDATE customer_loyalty SET current_points = ?, lifetime_points = ?,
             tier_achieved_at = CASE WHEN current_tier <> ? THEN ? ELSE tier_achieved_at END,
             current_tier = ?,
             last_earn_at = CASE WHEN ? = 'earn' THEN ? ELSE last_earn_at END,
             last_redeem_at = CASE WHEN ? = 'redeem' THEN ? ELSE last_redeem_at END,
             updated_at = ?
           WHERE id = ?`
        )
        .run(next.points, next.lifetimePoints, next.tier, now, next.tier, change.type, now, change.type, now, now, acct.id);
      this.db
        .prepare(
          `INSERT INTO loyalty_transactions (id, customer_loyalty_id, order_id, transaction_type, points, description,
             order_total_cents, discount_amount_cents, processed_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(crypto.randomUUID(), acct.id, change.orderId ?? null, change.type, change.points, change.description ?? null,
          change.orderTotalCents ?? null, change.discountCents ?? null, change.actorId ?? null, now);
      const balance: LoyaltyBalance = { programId: program.id, points: next.points, lifetimePoints: next.lifetimePoints, tier: next.tier };
      const event = loyaltyEventFor(change.type);
      if (event) this.insertOutboxEvent(event, loyaltyEventPayload(change, balance));
      return balance;
    }
  }

  async getLoyaltyOrderTransactions(orderId: string): Promise<LoyaltyOrderTxn[]> {
    try {
      const rows = this.db
        .prepare(
          `SELECT cl.customer_id, t.transaction_type, t.points, t.description
             FROM loyalty_transactions t JOIN customer_loyalty cl ON cl.id = t.customer_loyalty_id
            WHERE t.order_id = ? ORDER BY t.created_at`
        )
        .all(orderId) as DbRow[];
      return rows.map(toLoyaltyOrderTxn);
    } catch (error) {
      logger.error('Error reading loyalty transactions:', error);
      throw new DatabaseError('Failed to read loyalty transactions');
    }
  }

  /** Accounts holding points whose last earn (or creation) is before `cutoffMs`. */
  async listIdleLoyaltyAccounts(cutoffMs: number): Promise<Array<{ customerId: string; points: number }>> {
    try {
      const rows = this.db
        .prepare('SELECT customer_id, current_points FROM customer_loyalty WHERE current_points > 0 AND COALESCE(last_earn_at, created_at) < ?')
        .all(cutoffMs) as DbRow[];
      return rows.map((row) => ({ customerId: String(row.customer_id), points: Number(row.current_points) }));
    } catch (error) {
      logger.error('Error listing idle loyalty accounts:', error);
      throw new DatabaseError('Failed to list idle loyalty accounts');
    }
  }

  async getExternalLoyaltyId(customerId: string): Promise<string | null> {
    try {
      const r = this.db.prepare('SELECT external_loyalty_id FROM customers WHERE id = ?').get(customerId) as DbRow | undefined;
      return (r?.external_loyalty_id as string | null | undefined) ?? null;
    } catch (error) {
      logger.error('Error reading external loyalty id:', error);
      throw new DatabaseError('Failed to read external loyalty id');
    }
  }

  async setExternalLoyaltyId(customerId: string, externalId: string | null): Promise<boolean> {
    try {
      return this.db.prepare('UPDATE customers SET external_loyalty_id = ? WHERE id = ?').run(externalId, customerId).changes > 0;
    } catch (error) {
      logger.error('Error saving external loyalty id:', error);
      throw new DatabaseError('Failed to save external loyalty id');
    }
  }

  async getGiftCardHistory(id: string): Promise<GiftCardLedgerEntry[]> {
    try {
      const rows = this.db
        .prepare(
          `SELECT id, kind, amount_cents, order_id, created_at FROM gift_card_ledger
           WHERE gift_card_id = ? ORDER BY created_at DESC, id`
        )
        .all(id) as DbRow[];
      return rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        amountCents: Number(r.amount_cents),
        orderId: r.order_id ?? null,
        createdAt: Number(r.created_at),
      }));
    } catch (error) {
      logger.error('Error reading gift card history:', error);
      throw new DatabaseError('Failed to read gift card history');
    }
  }

  // ===== Invoices =====
  // Same contract as the Postgres adapter. Every write runs in a BEGIN IMMEDIATE transaction, so the
  // write lock is held from the first read: the counter bump, the paid_cents read and the payment
  // insert cannot interleave with another writer.

  private readInvoice(id: string): Invoice | null {
    const r = this.db.prepare(`${INVOICE_SELECT} WHERE i.id = ?`).get(id) as DbRow | undefined;
    return r ? invoiceFromRow(r) : null;
  }

  private loadInvoiceDetail(invoice: Invoice): InvoiceDetail {
    const lines = this.db.prepare('SELECT * FROM invoice_lines WHERE invoice_id = ? ORDER BY position').all(invoice.id) as DbRow[];
    const payments = this.db
      .prepare('SELECT * FROM invoice_payments WHERE invoice_id = ? ORDER BY created_at, rowid')
      .all(invoice.id) as DbRow[];
    return { ...invoice, lines: lines.map(invoiceLineFromRow), payments: payments.map(invoicePaymentFromRow) };
  }

  async createInvoice(input: NewInvoice): Promise<CreatedInvoice> {
    return this.giftCardTransaction('create invoice', () => this.createInvoiceSync(input));
  }

  /** The body of createInvoice for a caller already inside a transaction, so a renewal can bill atomically. */
  private createInvoiceSync(input: NewInvoice): CreatedInvoice {
    {
      const { source } = input;
      let customerId: string | null;
      let notes = input.notes;
      let totals: { subtotalCents: number; taxCents: number; totalCents: number };
      let quoteId: string | null = null;
      let quoteAccepted = false;

      if (source.kind === 'quote') {
        const q = this.db
          .prepare(
            `SELECT id, customer_id, status, notes, subtotal_cents, tax_total_cents, total_cents, expires_at
             FROM quotes WHERE id = ?`
          )
          .get(source.quoteId) as DbRow | undefined;
        if (!q) throw new NotFoundError('Quote');
        if (this.db.prepare('SELECT 1 FROM invoices WHERE quote_id = ?').get(source.quoteId)) {
          throw new ConflictError('This quote has already been invoiced', 'QUOTE_ALREADY_INVOICED');
        }
        const quote = quoteForInvoice(q, input.nowMs);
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

      const counter = this.db
        .prepare(
          `INSERT INTO invoice_counters (org_id, next_number) VALUES (?, 2)
           ON CONFLICT (org_id) DO UPDATE SET next_number = next_number + 1
           RETURNING next_number - 1 AS number`
        )
        .get(INVOICE_ORG_ID) as DbRow;
      const created = this.db
        .prepare(
          `INSERT INTO invoices (org_id, number, customer_id, quote_id, status, issue_date, due_date,
                                 subtotal_cents, tax_cents, total_cents, notes, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
        )
        .get(
          INVOICE_ORG_ID, counter.number, customerId, quoteId, input.status, input.issueDate, input.dueDate,
          totals.subtotalCents, totals.taxCents, totals.totalCents, notes, input.actorId, input.nowMs
        ) as DbRow;
      const id: string = created.id;

      if (source.kind === 'quote') {
        // Copied in SQL from the quote's own frozen cents, so nothing is repriced or rounded.
        this.db
          .prepare(
            `INSERT INTO invoice_lines (org_id, invoice_id, position, service_id, product_id, variant_id,
                                        modifier_option_ids, notes, description, quantity, unit_price_cents, line_total_cents)
             SELECT ?, ?, ROW_NUMBER() OVER (ORDER BY qi.rowid), qi.service_id, qi.product_id, qi.variant_id,
                    qi.modifier_option_ids, qi.notes, qi.description, qi.quantity, qi.unit_price_cents, qi.line_total_cents
             FROM quote_items qi WHERE qi.quote_id = ?`
          )
          .run(INVOICE_ORG_ID, id, source.quoteId);
        if (quoteAccepted) this.db.prepare("UPDATE quotes SET status = 'accepted' WHERE id = ?").run(source.quoteId);
      } else {
        const insertLine = this.db.prepare(
          `INSERT INTO invoice_lines (org_id, invoice_id, position, service_id, product_id, variant_id,
                                      modifier_option_ids, notes, description, quantity, unit_price_cents, line_total_cents)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const [position, line] of source.lines.entries()) {
          insertLine.run(INVOICE_ORG_ID, id, position + 1, ...invoiceLineColumns(line));
        }
      }

      const invoice = this.readInvoice(id) as Invoice;
      this.insertOutboxEvent('invoice.created', invoiceEventPayload(invoice));
      if (quoteId && quoteAccepted) {
        this.insertOutboxEvent('quote.accepted', { id: quoteId, customerId, invoiceId: id, totalCents: invoice.totalCents });
      }
      return { invoice: this.loadInvoiceDetail(invoice), quoteAccepted };
    }
  }

  async getInvoice(id: string): Promise<InvoiceDetail | null> {
    try {
      const invoice = this.readInvoice(id);
      return invoice ? this.loadInvoiceDetail(invoice) : null;
    } catch (error) {
      logger.error('Error reading invoice:', error);
      throw new DatabaseError('Failed to read invoice');
    }
  }

  async listInvoices(filter: InvoiceListFilter, limit: number, offset: number): Promise<{ invoices: Invoice[]; total: number }> {
    try {
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.status) { where.push('i.status = ?'); params.push(filter.status); }
      if (filter.customerId) { where.push('i.customer_id = ?'); params.push(filter.customerId); }
      if (filter.number) { where.push('i.number = ?'); params.push(filter.number); }
      const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
      const rows = this.db
        .prepare(`${INVOICE_SELECT}${clause} ORDER BY i.number DESC LIMIT ? OFFSET ?`)
        .all(...params, limit, offset) as DbRow[];
      const total = this.db.prepare(`SELECT COUNT(*) AS n FROM invoices i${clause}`).get(...params) as DbRow;
      return { invoices: rows.map(invoiceFromRow), total: Number(total.n) };
    } catch (error) {
      logger.error('Error listing invoices:', error);
      throw new DatabaseError('Failed to list invoices');
    }
  }

  async recordInvoicePayment(input: NewInvoicePayment): Promise<RecordedInvoicePayment> {
    return this.giftCardTransaction('record invoice payment', () => {
      const before = this.readInvoice(input.invoiceId);
      if (!before) throw new NotFoundError('Invoice');
      assertPayable(before, input.amountCents);
      const inserted = this.db
        .prepare(
          `INSERT INTO invoice_payments (org_id, invoice_id, method, amount_cents, reference, register_id,
                                         drawer_session_id, recorded_by, created_at, tender_type_id, tender_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
        )
        .get(
          INVOICE_ORG_ID, input.invoiceId, input.method, input.amountCents, input.reference, input.registerId,
          input.drawerSessionId, input.actorId, input.nowMs, input.tenderTypeId ?? null, input.tenderName ?? null
        ) as DbRow;
      const paidCents = before.paidCents + input.amountCents;
      const status = statusAfterPayment(before.totalCents, paidCents);
      this.db.prepare('UPDATE invoices SET paid_cents = ?, status = ? WHERE id = ?').run(paidCents, status, input.invoiceId);
      const invoice = this.readInvoice(input.invoiceId) as Invoice;
      const paidInFull = status === 'paid';
      if (paidInFull) this.insertOutboxEvent('invoice.paid', invoiceEventPayload(invoice));
      return { invoice, payment: invoicePaymentFromRow(inserted), paidInFull };
    });
  }

  /** Only an invoice with no payments; void is final. */
  async voidInvoice(id: string): Promise<Invoice> {
    return this.giftCardTransaction('void invoice', () => {
      const before = this.readInvoice(id);
      if (!before) throw new NotFoundError('Invoice');
      const count = this.db.prepare('SELECT COUNT(*) AS n FROM invoice_payments WHERE invoice_id = ?').get(id) as DbRow;
      assertVoidable(before, Number(count.n));
      this.db.prepare("UPDATE invoices SET status = 'void' WHERE id = ?").run(id);
      const invoice = this.readInvoice(id) as Invoice;
      this.insertOutboxEvent('invoice.voided', invoiceEventPayload(invoice));
      return invoice;
    });
  }

  /** One statement, so it is idempotent: a second run finds nothing left to flip. */
  async markInvoicesOverdue(today: string): Promise<number> {
    try {
      const rows = this.db
        .prepare(
          `UPDATE invoices SET status = 'overdue'
           WHERE status IN ('sent', 'partly_paid') AND due_date < ? AND paid_cents < total_cents
           RETURNING id`
        )
        .all(today);
      return rows.length;
    } catch (error) {
      logger.error('Error marking invoices overdue:', error);
      throw new DatabaseError('Failed to mark invoices overdue');
    }
  }

  /** Draft to sent in one statement, so it cannot overwrite a payment's status. False when it was not a draft. */
  async markInvoiceSent(id: string): Promise<boolean> {
    try {
      return this.db.prepare("UPDATE invoices SET status = 'sent' WHERE id = ? AND status = 'draft' RETURNING id").all(id).length > 0;
    } catch (error) {
      logger.error('Error marking invoice sent:', error);
      throw new DatabaseError('Failed to mark invoice sent');
    }
  }

  /** Open invoices (not void, not paid, balance above zero) issued by `asOf`, bucketed by days past due. */
  async getArAging(asOf: string): Promise<ArAging> {
    try {
      const rows = this.db
        .prepare(
          `SELECT i.id, i.number, i.customer_id, c.name AS customer_name, i.due_date,
                  (i.total_cents - i.paid_cents) AS balance_cents
           FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
           WHERE i.status NOT IN ('draft', 'void', 'paid') AND i.total_cents > i.paid_cents AND i.issue_date <= ?`
        )
        .all(asOf) as DbRow[];
      return buildArAging(rows.map(openInvoiceFromRow), asOf);
    } catch (error) {
      logger.error('Error getting AR aging:', error);
      throw new DatabaseError('Failed to get AR aging');
    }
  }

  // ===== Accounting =====

  async getJournalFacts(fromMs: number, toMs: number): Promise<JournalFact[]> {
    try {
      const sql = journalFactsSql({
        ts: (col) => col,
        within: (col) => `${col} >= @from AND ${col} < @to`,
      });
      return (this.db.prepare(sql).all({ from: fromMs, to: toMs }) as DbRow[]).map((row) => ({
        ts: Number(row.ts), kind: row.kind as JournalFactKind, ref: String(row.ref), cents: Number(row.cents), campaign: String(row.campaign ?? ''),
      }));
    } catch (error) {
      logger.error('Error reading journal facts:', error);
      throw new DatabaseError('Failed to read journal facts');
    }
  }

  async listAccountMappings(): Promise<AccountMapping[]> {
    try {
      return (
        this.db.prepare('SELECT id, source_kind, source_id, account_ref FROM account_mappings ORDER BY source_kind, source_id').all() as DbRow[]
      ).map(mappingFromRow);
    } catch (error) {
      logger.error('Error listing account mappings:', error);
      throw new DatabaseError('Failed to list account mappings');
    }
  }

  async setAccountMapping(sourceKind: string, sourceId: string | null, accountRef: string): Promise<AccountMapping> {
    try {
      const updated = this.db
        .prepare('UPDATE account_mappings SET account_ref = ? WHERE source_kind = ? AND source_id IS ? RETURNING id, source_kind, source_id, account_ref')
        .get(accountRef, sourceKind, sourceId) as DbRow | undefined;
      if (updated) return mappingFromRow(updated);
      const r = this.db
        .prepare('INSERT INTO account_mappings (source_kind, source_id, account_ref) VALUES (?, ?, ?) RETURNING id, source_kind, source_id, account_ref')
        .get(sourceKind, sourceId, accountRef) as DbRow;
      return mappingFromRow(r);
    } catch (error) {
      logger.error('Error saving account mapping:', error);
      throw new DatabaseError('Failed to save account mapping');
    }
  }

  // ===== Tender types (T-68) =====

  async listTenderTypes(): Promise<TenderType[]> {
    try {
      return (this.db.prepare(`SELECT ${TENDER_TYPE_COLUMNS} FROM tender_types ORDER BY sort_order, lower(name)`).all() as DbRow[]).map(tenderTypeFromRow);
    } catch (error) {
      logger.error('Error listing tender types:', error);
      throw new DatabaseError('Failed to list tender types');
    }
  }

  async getTenderType(id: string): Promise<TenderType | null> {
    try {
      const row = this.db.prepare(`SELECT ${TENDER_TYPE_COLUMNS} FROM tender_types WHERE id = ?`).get(id) as DbRow | undefined;
      return row ? tenderTypeFromRow(row) : null;
    } catch (error) {
      logger.error('Error reading tender type:', error);
      throw new DatabaseError('Failed to read tender type');
    }
  }

  async createTenderType(input: NewTenderType): Promise<TenderType> {
    try {
      const row = this.db
        .prepare(
          `INSERT INTO tender_types (name, enabled, sort_order, reference_mode, reference_label, cashier_note)
           VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM tender_types), ?, ?, ?)
           RETURNING ${TENDER_TYPE_COLUMNS}`
        )
        .get(input.name, input.enabled ? 1 : 0, input.referenceMode, input.referenceLabel, input.cashierNote ?? null) as DbRow;
      return tenderTypeFromRow(row);
    } catch (error) {
      if ((error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ConflictError('A payment type with that name already exists');
      logger.error('Error creating tender type:', error);
      throw new DatabaseError('Failed to create tender type');
    }
  }

  async updateTenderType(id: string, patch: TenderTypePatch): Promise<TenderType | null> {
    const sets = tenderTypePatchColumns(patch);
    if (sets.length === 0) return this.getTenderType(id);
    try {
      const row = this.db
        .prepare(`UPDATE tender_types SET ${sets.map(([column]) => `${column} = ?`).join(', ')} WHERE id = ? RETURNING ${TENDER_TYPE_COLUMNS}`)
        .get(...sets.map(([, value]) => (typeof value === 'boolean' ? (value ? 1 : 0) : value)), id) as DbRow | undefined;
      return row ? tenderTypeFromRow(row) : null;
    } catch (error) {
      if ((error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ConflictError('A payment type with that name already exists');
      logger.error('Error updating tender type:', error);
      throw new DatabaseError('Failed to update tender type');
    }
  }

  async deleteTenderType(id: string): Promise<TenderTypeDeletion> {
    try {
      const deleted = this.db
        .prepare('DELETE FROM tender_types WHERE id = ? AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.tender_type_id = tender_types.id) AND NOT EXISTS (SELECT 1 FROM invoice_payments ip WHERE ip.tender_type_id = tender_types.id)')
        .run(id);
      if (deleted.changes > 0) return 'deleted';
      return (await this.getTenderType(id)) ? 'in_use' : 'missing';
    } catch (error) {
      logger.error('Error deleting tender type:', error);
      throw new DatabaseError('Failed to delete tender type');
    }
  }

  /** What a drawer session took, by tender (register sales since it opened, plus invoice payments taken on it); a custom tender by the name it was rung under. */
  async getDrawerTenderTotals(sessionId: string): Promise<TenderTotal[]> {
    try {
      const rows = this.db
        .prepare(
          `SELECT MAX(glabel) AS name, COUNT(*) AS count, SUM(cents) AS cents
           FROM (
             SELECT ${TENDER_GROUP_SQL.key} AS gkey, ${TENDER_GROUP_SQL.label} AS glabel, p.amount_cents AS cents
             FROM cash_drawer_sessions s
             JOIN payments p ON p.register_id = s.register_id AND p.created_at >= s.opened_at
                            AND (s.closed_at IS NULL OR p.created_at <= s.closed_at)
             WHERE s.id = ?
             UNION ALL
             SELECT ${TENDER_GROUP_SQL.key} AS gkey, ${TENDER_GROUP_SQL.label} AS glabel, p.amount_cents AS cents
             FROM invoice_payments p
             WHERE p.drawer_session_id = ?
           )
           GROUP BY gkey ORDER BY 3 DESC, 1`
        )
        .all(sessionId, sessionId) as DbRow[];
      return rows.map((row) => ({ name: String(row.name), count: Number(row.count), amountCents: Number(row.cents) }));
    } catch (error) {
      logger.error('Error reading drawer tender totals:', error);
      throw new DatabaseError('Failed to read drawer tender totals');
    }
  }

  async deleteAccountMapping(id: string): Promise<boolean> {
    try {
      return this.db.prepare('DELETE FROM account_mappings WHERE id = ?').run(id).changes > 0;
    } catch (error) {
      logger.error('Error deleting account mapping:', error);
      throw new DatabaseError('Failed to delete account mapping');
    }
  }

  async recordAccountingSync(input: AccountingSync): Promise<void> {
    try {
      this.db
        .prepare(
          `INSERT INTO accounting_sync_log (provider, business_date, status, external_ref, error) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (org_id, provider, business_date)
           DO UPDATE SET status = excluded.status, external_ref = excluded.external_ref, error = excluded.error`
        )
        .run(input.provider, input.businessDate, input.status, input.externalRef, input.error);
    } catch (error) {
      logger.error('Error recording accounting sync:', error);
      throw new DatabaseError('Failed to record accounting sync');
    }
  }

  async listAccountingSyncs(provider: string): Promise<AccountingSync[]> {
    try {
      return (
        this.db
          .prepare('SELECT provider, business_date, status, external_ref, error FROM accounting_sync_log WHERE provider = ? ORDER BY business_date')
          .all(provider) as DbRow[]
      ).map(syncFromRow);
    } catch (error) {
      logger.error('Error listing accounting syncs:', error);
      throw new DatabaseError('Failed to list accounting syncs');
    }
  }

  async getAccountingConnection(provider: string): Promise<AccountingConnection | null> {
    try {
      const r = this.db.prepare(`SELECT ${CONNECTION_COLUMNS} FROM accounting_connections WHERE provider = ?`).get(provider) as DbRow | undefined;
      return r ? connectionFromRow(r) : null;
    } catch (error) {
      logger.error('Error reading accounting connection:', error);
      throw new DatabaseError('Failed to read accounting connection');
    }
  }

  async saveAccountingConnection(c: AccountingConnection): Promise<void> {
    try {
      this.db
        .prepare(
          `INSERT INTO accounting_connections (${CONNECTION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (org_id, provider) DO UPDATE SET credentials = excluded.credentials, realm_id = excluded.realm_id,
             environment = excluded.environment, connect_nonce = excluded.connect_nonce,
             connect_expires_at = excluded.connect_expires_at, connected_at = excluded.connected_at`
        )
        .run(c.provider, c.credentials, c.realmId, c.environment, c.connectNonce, c.connectExpiresAt, c.connectedAt);
    } catch (error) {
      logger.error('Error saving accounting connection:', error);
      throw new DatabaseError('Failed to save accounting connection');
    }
  }

  /** Spends the OAuth nonce: true for exactly one caller, and only before it expires. */
  async consumeConnectNonce(provider: string, nonce: string, nowMs: number): Promise<boolean> {
    try {
      return (
        this.db
          .prepare('UPDATE accounting_connections SET connect_nonce = NULL WHERE provider = ? AND connect_nonce = ? AND connect_expires_at > ?')
          .run(provider, nonce, nowMs).changes > 0
      );
    } catch (error) {
      logger.error('Error spending accounting connect nonce:', error);
      throw new DatabaseError('Failed to spend accounting connect nonce');
    }
  }

  async deleteAccountingConnection(provider: string): Promise<void> {
    try {
      this.db.prepare('DELETE FROM accounting_connections WHERE provider = ?').run(provider);
    } catch (error) {
      logger.error('Error deleting accounting connection:', error);
      throw new DatabaseError('Failed to delete accounting connection');
    }
  }

  // ===== Memberships =====
  // Same contract as the Postgres adapter; BEGIN IMMEDIATE holds the write lock from the first read.

  private toPlan(id: string): MembershipPlan | null {
    const r = this.db.prepare(`${PLAN_SELECT} WHERE id = ?`).get(id) as DbRow | undefined;
    return r ? planFromRow(r) : null;
  }

  private toSubscription(id: string): Subscription | null {
    const r = this.db.prepare(`${SUBSCRIPTION_SELECT} WHERE s.id = ?`).get(id) as DbRow | undefined;
    return r ? subscriptionFromRow(r) : null;
  }

  async listMembershipPlans(): Promise<MembershipPlan[]> {
    try {
      return (this.db.prepare(`${PLAN_SELECT} ORDER BY name, id`).all() as DbRow[]).map(planFromRow);
    } catch (error) {
      logger.error('Error listing membership plans:', error);
      throw new DatabaseError('Failed to list membership plans');
    }
  }

  async getMembershipPlan(id: string): Promise<MembershipPlan | null> {
    try {
      return this.toPlan(id);
    } catch (error) {
      logger.error('Error reading membership plan:', error);
      throw new DatabaseError('Failed to read membership plan');
    }
  }

  async createMembershipPlan(input: NewMembershipPlan): Promise<MembershipPlan> {
    try {
      const r = this.db
        .prepare('INSERT INTO membership_plans (name, price_cents, "interval", benefits, active) VALUES (?, ?, ?, ?, ?) RETURNING id')
        .get(input.name, input.priceCents, input.interval, JSON.stringify(input.benefits), input.active ? 1 : 0) as DbRow;
      return this.toPlan(r.id) as MembershipPlan;
    } catch (error) {
      logger.error('Error creating membership plan:', error);
      throw new DatabaseError('Failed to create membership plan');
    }
  }

  async updateMembershipPlan(id: string, patch: Partial<NewMembershipPlan>): Promise<MembershipPlan | null> {
    try {
      const changed = this.db
        .prepare(
          `UPDATE membership_plans SET name = COALESCE(?, name), price_cents = COALESCE(?, price_cents),
             "interval" = COALESCE(?, "interval"), benefits = COALESCE(?, benefits), active = COALESCE(?, active)
           WHERE id = ?`
        )
        .run(
          patch.name ?? null, patch.priceCents ?? null, patch.interval ?? null,
          patch.benefits ? JSON.stringify(patch.benefits) : null, patch.active === undefined ? null : patch.active ? 1 : 0, id
        ).changes;
      return changed > 0 ? this.toPlan(id) : null;
    } catch (error) {
      logger.error('Error updating membership plan:', error);
      throw new DatabaseError('Failed to update membership plan');
    }
  }

  async createSubscription(input: NewSubscription): Promise<Subscription> {
    try {
      const r = this.db
        .prepare('INSERT INTO subscriptions (customer_id, plan_id, current_period_start, next_renewal_at) VALUES (?, ?, ?, ?) RETURNING id')
        .get(input.customerId, input.planId, input.startDate, input.startDate) as DbRow;
      return this.toSubscription(r.id) as Subscription;
    } catch (error) {
      logger.error('Error creating subscription:', error);
      throw new DatabaseError('Failed to create subscription');
    }
  }

  async getSubscription(id: string): Promise<Subscription | null> {
    try {
      return this.toSubscription(id);
    } catch (error) {
      logger.error('Error reading subscription:', error);
      throw new DatabaseError('Failed to read subscription');
    }
  }

  async listSubscriptions(filter: SubscriptionFilter): Promise<Subscription[]> {
    try {
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.customerId) { where.push('s.customer_id = ?'); params.push(filter.customerId); }
      if (filter.status) { where.push('s.status = ?'); params.push(filter.status); }
      const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
      const rows = this.db.prepare(`${SUBSCRIPTION_SELECT}${clause} ORDER BY s.created_at DESC, s.id`).all(...params) as DbRow[];
      return rows.map(subscriptionFromRow);
    } catch (error) {
      logger.error('Error listing subscriptions:', error);
      throw new DatabaseError('Failed to list subscriptions');
    }
  }

  /** Null when the subscription is not in one of `change.from`; the event is queued in the same transaction. */
  async changeSubscriptionStatus(id: string, change: SubscriptionStatusChange): Promise<Subscription | null> {
    return this.giftCardTransaction('change subscription status', () => {
      const marks = change.from.map(() => '?').join(', ');
      const changed = this.db
        .prepare(`UPDATE subscriptions SET status = ?, next_renewal_at = COALESCE(?, next_renewal_at) WHERE id = ? AND status IN (${marks})`)
        .run(change.to, change.nextRenewalAt ?? null, id, ...change.from).changes;
      if (changed === 0) return null;
      const sub = this.toSubscription(id) as Subscription;
      if (change.event) this.insertOutboxEvent(change.event, subscriptionEventPayload(sub));
      return sub;
    });
  }

  /** Null when the period is not due any more (already billed, paused, cancelled): nothing is written. */
  async renewSubscription(input: SubscriptionRenewal): Promise<RenewedSubscription | null> {
    return this.giftCardTransaction('renew subscription', () => {
      const due = this.db
        .prepare("SELECT id FROM subscriptions WHERE id = ? AND status = 'active' AND next_renewal_at = ?")
        .get(input.subscriptionId, input.periodStart);
      if (!due) return null;
      const renewal = this.db
        .prepare(
          `INSERT INTO subscription_renewals (subscription_id, period_start) VALUES (?, ?)
           ON CONFLICT (org_id, subscription_id, period_start) DO NOTHING RETURNING id`
        )
        .get(input.subscriptionId, input.periodStart) as DbRow | undefined;
      if (!renewal) return null;
      const { invoice } = this.createInvoiceSync(input.invoice);
      this.db.prepare('UPDATE subscription_renewals SET invoice_id = ? WHERE id = ?').run(invoice.id, renewal.id);
      this.db
        .prepare('UPDATE subscriptions SET current_period_start = ?, next_renewal_at = ? WHERE id = ?')
        .run(input.periodStart, input.nextRenewalAt, input.subscriptionId);
      const subscription = this.toSubscription(input.subscriptionId) as Subscription;
      const credit = subscription.benefits.prepaidCreditCents ?? 0;
      if (credit > 0) {
        this.db
          .prepare(
            `INSERT INTO membership_credit_ledger (subscription_id, kind, amount_cents, period_start)
             VALUES (?, 'grant', ?, ?) ON CONFLICT DO NOTHING`
          )
          .run(input.subscriptionId, credit, input.periodStart);
      }
      this.insertOutboxEvent('subscription.renewed', subscriptionEventPayload(subscription, {
        invoiceId: invoice.id, totalCents: invoice.totalCents,
      }));
      return { invoice, subscription };
    });
  }

  /** Stores the processor references and sets the payment mode to match; null when cancelled or unknown. */
  async setSubscriptionCard(id: string, card: SubscriptionCard): Promise<Subscription | null> {
    try {
      const r = this.db
        .prepare(
          `UPDATE subscriptions SET stripe_customer_ref = ?, card_token_ref = ?,
             payment_mode = CASE WHEN ? IS NULL THEN 'manual' ELSE 'card' END
           WHERE id = ? AND status <> 'cancelled'`
        )
        .run(card.customerRef, card.paymentMethodRef, card.paymentMethodRef, id);
      return r.changes > 0 ? this.toSubscription(id) : null;
    } catch (error) {
      logger.error('Error saving subscription card:', error);
      throw new DatabaseError('Failed to save subscription card');
    }
  }

  /** True for the one caller that records `key`; a repeat of the same key is false, so a message goes out once. */
  async claimSubscriptionReminder(id: string, key: string): Promise<boolean> {
    try {
      return this.db.prepare('UPDATE subscriptions SET last_reminder = ? WHERE id = ? AND last_reminder IS NOT ?').run(key, id, key).changes > 0;
    } catch (error) {
      logger.error('Error claiming subscription reminder:', error);
      throw new DatabaseError('Failed to claim subscription reminder');
    }
  }

  async listBenefitUsage(subscriptionId: string, periodStart: string): Promise<Array<{ productId: string; qty: number }>> {
    try {
      const rows = this.db
        .prepare('SELECT product_id, qty FROM membership_benefit_usage WHERE subscription_id = ? AND period_start = ?')
        .all(subscriptionId, periodStart) as DbRow[];
      return rows.map((row) => ({ productId: String(row.product_id), qty: Number(row.qty) }));
    } catch (error) {
      logger.error('Error listing membership benefit usage:', error);
      throw new DatabaseError('Failed to list membership benefit usage');
    }
  }

  async getMembershipCreditCents(subscriptionId: string): Promise<number> {
    try {
      const row = this.db
        .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS cents FROM membership_credit_ledger WHERE subscription_id = ?')
        .get(subscriptionId) as DbRow;
      return Number(row.cents);
    } catch (error) {
      logger.error('Error reading membership credit:', error);
      throw new DatabaseError('Failed to read membership credit');
    }
  }

  /** Runs on the order's transaction; SQLite has one writer, so the check and the write cannot interleave. */
  private recordBenefitUseTx(use: BenefitUse): void {
    const full = new ConflictError('A free membership item was already used; price the cart again', 'MEMBERSHIP_BENEFIT_LIMIT');
    if (use.qty > use.limit) throw full;
    const r = this.db
      .prepare(
        `INSERT INTO membership_benefit_usage (subscription_id, period_start, product_id, qty) VALUES (?, ?, ?, ?)
         ON CONFLICT (org_id, subscription_id, period_start, product_id)
         DO UPDATE SET qty = qty + excluded.qty WHERE qty + excluded.qty <= ?`
      )
      .run(use.subscriptionId, use.periodStart, use.productId, use.qty, use.limit);
    if (r.changes === 0) throw full;
  }

  private spendMembershipCreditTx(input: { subscriptionId: string; amountCents: number; orderId: string }): void {
    const active = this.db.prepare("SELECT id FROM subscriptions WHERE id = ? AND status = 'active'").get(input.subscriptionId);
    if (!active) throw new ValidationError('That membership is not active');
    const balance = this.db
      .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS cents FROM membership_credit_ledger WHERE subscription_id = ?')
      .get(input.subscriptionId) as DbRow;
    if (Number(balance.cents) < input.amountCents) {
      throw new ValidationError('The membership credit does not cover that amount');
    }
    this.db
      .prepare("INSERT INTO membership_credit_ledger (subscription_id, kind, amount_cents, order_id) VALUES (?, 'spend', ?, ?)")
      .run(input.subscriptionId, -input.amountCents, input.orderId);
  }

  async getMembershipCreditRefundRoom(orderId: string, excludeReturnId?: string): Promise<CreditRefundRoom | null> {
    try {
      return this.creditRefundRoom(orderId, excludeReturnId);
    } catch (error) {
      logger.error('Error reading membership credit refund room:', error);
      throw new DatabaseError('Failed to read membership credit refund room');
    }
  }

  private creditRefundRoom(orderId: string, excludeReturnId?: string): CreditRefundRoom | null {
    const paid = this.db
      .prepare("SELECT reference, SUM(amount_cents) AS cents FROM payments WHERE order_id = ? AND method = 'membership_credit' GROUP BY reference")
      .get(orderId) as DbRow | undefined;
    if (!paid) return null;
    const refunded = this.db
      .prepare("SELECT COALESCE(SUM(amount_cents), 0) AS cents FROM membership_credit_ledger WHERE order_id = ? AND kind = 'refund' AND return_id IS NOT ?")
      .get(orderId, excludeReturnId ?? null) as DbRow;
    return { subscriptionId: String(paid.reference), paidCents: Number(paid.cents), refundedCents: Number(refunded.cents) };
  }

  /** Same contract as the Postgres adapter: once per return, in one transaction. */
  async restoreMembershipBenefitsForReturn(returnId: string, creditCents: number): Promise<BenefitRestoreResult> {
    try {
      return this.db.transaction((): BenefitRestoreResult => {
        const result: BenefitRestoreResult = { restoredUnits: 0, creditCents: 0 };
        const claim = this.db
          .prepare("UPDATE returns SET benefits_restored = '[]' WHERE id = ? AND benefits_restored IS NULL RETURNING original_order_id")
          .get(returnId) as DbRow | undefined;
        if (!claim) return result;
        const orderId = String(claim.original_order_id);

        const order = this.db.prepare('SELECT membership_use FROM orders WHERE id = ?').get(orderId) as DbRow | undefined;
        const uses = (order?.membership_use ? JSON.parse(String(order.membership_use)) : []) as BenefitUse[];
        if (uses.length > 0) {
          const returned = this.db
            .prepare('SELECT product_id, SUM(return_quantity) AS qty FROM return_items WHERE return_id = ? GROUP BY product_id')
            .all(returnId) as DbRow[];
          const prior = this.db
            .prepare('SELECT benefits_restored FROM returns WHERE original_order_id = ? AND id <> ? AND benefits_restored IS NOT NULL')
            .all(orderId, returnId) as DbRow[];
          const plan = planBenefitRestore(
            uses,
            new Map(returned.map((r) => [String(r.product_id), Number(r.qty)])),
            sumClaimed(prior.map((r) => JSON.parse(String(r.benefits_restored))))
          );
          this.db.prepare('UPDATE returns SET benefits_restored = ? WHERE id = ?').run(JSON.stringify(plan), returnId);
          for (const use of plan) {
            const sub = this.db.prepare('SELECT CAST(current_period_start AS TEXT) AS period FROM subscriptions WHERE id = ?').get(use.subscriptionId) as DbRow | undefined;
            if (sub?.period !== use.periodStart) continue; // an old period is not reopened
            this.db
              .prepare('UPDATE membership_benefit_usage SET qty = MAX(qty - ?, 0) WHERE subscription_id = ? AND period_start = ? AND product_id = ?')
              .run(use.qty, use.subscriptionId, use.periodStart, use.productId);
            result.restoredUnits += use.qty;
          }
        }

        if (creditCents > 0) {
          const room = this.creditRefundRoom(orderId);
          const cents = room ? Math.min(creditCents, room.paidCents - room.refundedCents) : 0;
          if (room && cents > 0) {
            this.db
              .prepare("INSERT INTO membership_credit_ledger (subscription_id, kind, amount_cents, order_id, return_id) VALUES (?, 'refund', ?, ?, ?)")
              .run(room.subscriptionId, cents, orderId, returnId);
            result.creditCents = cents;
          }
        }
        return result;
      })();
    } catch (error) {
      logger.error('Error restoring membership benefits:', error);
      throw new DatabaseError('Failed to restore membership benefits');
    }
  }

  // ===== Vendors, purchase orders and receiving =====
  // Same contract as the Postgres adapter. Writes run in a BEGIN IMMEDIATE transaction, so the
  // counter bump, the qty_received read and the stock add cannot interleave with another writer.
  // Ids are generated here (a UUID, not the column's hex default) so route validation accepts them.

  private readPo(id: string): PurchaseOrder | null {
    const r = this.db.prepare(`${PO_SELECT} WHERE p.id = ?`).get(id) as DbRow | undefined;
    return r ? purchaseOrderFromRow(r) : null;
  }

  private readPoDetail(po: PurchaseOrder): PurchaseOrderDetail {
    const lines = this.db.prepare(`${PO_LINES_SELECT} WHERE l.po_id = ? ORDER BY l.position`).all(po.id) as DbRow[];
    return withLines(po, lines.map(purchaseOrderLineFromRow));
  }

  private requireVendor(id: string): void {
    if (!this.db.prepare('SELECT 1 FROM vendors WHERE id = ?').get(id)) throw new NotFoundError('Vendor');
  }

  private insertPoLines(poId: string, lines: NewPurchaseOrderLine[]): void {
    for (const [position, line] of lines.entries()) {
      const variants = this.db.prepare('SELECT id FROM product_variants WHERE product_id = ?').all(line.productId) as DbRow[];
      const variantId = resolveLineVariant(variants.map((v) => v.id), line.variantId);
      this.db
        .prepare(
          `INSERT INTO purchase_order_lines (id, org_id, po_id, position, product_id, variant_id, qty_ordered,
                                             unit_cost_cents, external_source, external_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          crypto.randomUUID(), PO_ORG_ID, poId, position + 1, line.productId, variantId, line.qtyOrdered,
          line.unitCostCents, line.externalSource ?? null, line.externalId ?? null
        );
    }
  }

  // ===== Campaigns (T-70) =====
  // Same contract as the Postgres adapter. This database holds one org, so there is no cross-org case.

  /** `{ id, name }` of a campaign, or the unknown-campaign error. */
  private campaignTag(id: string): { id: string; name: string } {
    const r = this.db.prepare('SELECT id, name FROM campaigns WHERE id = ?').get(id) as DbRow | undefined;
    if (!r) throw new ValidationError(UNKNOWN_CAMPAIGN);
    return { id: String(r.id), name: String(r.name) };
  }

  async createCampaign(input: NewCampaign): Promise<Campaign> {
    return this.giftCardTransaction('create campaign', () => {
      try {
        const r = this.db
          .prepare(
            `INSERT INTO campaigns (id, name, starts_on, ends_on, goal_cents, active, external_source, external_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
          )
          .get(
            crypto.randomUUID(), input.name, input.startsOn ?? null, input.endsOn ?? null, input.goalCents ?? null,
            (input.active ?? true) ? 1 : 0, input.externalSource ?? null, input.externalId ?? null, Date.now()
          ) as DbRow;
        return campaignFromRow(r);
      } catch (error) {
        if ((error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ConflictError('A campaign with that name already exists', CAMPAIGN_NAME_TAKEN);
        throw error;
      }
    });
  }

  async updateCampaign(id: string, patch: Partial<NewCampaign>): Promise<Campaign | null> {
    return this.giftCardTransaction('update campaign', () => {
      const current = this.db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id) as DbRow | undefined;
      if (!current) return null;
      const m = { ...campaignFromRow(current), ...patch };
      try {
        const r = this.db
          .prepare(
            `UPDATE campaigns SET name = ?, starts_on = ?, ends_on = ?, goal_cents = ?, active = ?, external_source = ?, external_id = ?
             WHERE id = ? RETURNING *`
          )
          .get(m.name, m.startsOn ?? null, m.endsOn ?? null, m.goalCents ?? null, m.active ? 1 : 0, m.externalSource ?? null, m.externalId ?? null, id) as DbRow;
        return campaignFromRow(r);
      } catch (error) {
        if ((error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ConflictError('A campaign with that name already exists', CAMPAIGN_NAME_TAKEN);
        throw error;
      }
    });
  }

  async getCampaign(id: string): Promise<Campaign | null> {
    try {
      const r = this.db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id) as DbRow | undefined;
      return r ? campaignFromRow(r) : null;
    } catch (error) {
      logger.error('Error reading campaign:', error);
      throw new DatabaseError('Failed to read campaign');
    }
  }

  async listCampaigns(): Promise<Campaign[]> {
    try {
      const rows = this.db.prepare('SELECT * FROM campaigns ORDER BY active DESC, lower(name), id').all() as DbRow[];
      return rows.map(campaignFromRow);
    } catch (error) {
      logger.error('Error listing campaigns:', error);
      throw new DatabaseError('Failed to list campaigns');
    }
  }

  /** 'has_sales' when any order carries the campaign: such a campaign can only be deactivated. */
  async deleteCampaign(id: string): Promise<'deleted' | 'not_found' | 'has_sales'> {
    return this.giftCardTransaction('delete campaign', () => {
      if (!this.db.prepare('SELECT 1 FROM campaigns WHERE id = ?').get(id)) return 'not_found';
      if (this.db.prepare('SELECT 1 FROM orders WHERE campaign_id = ? LIMIT 1').get(id)) return 'has_sales';
      this.db.prepare('DELETE FROM campaigns WHERE id = ?').run(id);
      return 'deleted';
    });
  }

  /** Sets the campaign of an order after the sale; returns the old and new tag, or null when there is no such order. */
  async setOrderCampaign(orderId: string, campaignId: string | null): Promise<{ before: string | null; after: string | null } | null> {
    return this.giftCardTransaction('retag order', () => {
      if (campaignId) this.campaignTag(campaignId);
      const old = this.db.prepare('SELECT campaign_id FROM orders WHERE id = ?').get(orderId) as DbRow | undefined;
      if (!old) return null;
      this.db.prepare('UPDATE orders SET campaign_id = ? WHERE id = ?').run(campaignId, orderId);
      return { before: old.campaign_id ?? null, after: campaignId };
    });
  }

  /** Per-campaign cents for orders placed in `range` and refunds raised in it; no range means all time. */
  async getCampaignTotals(range: ReportRange | null, campaignId?: string): Promise<CampaignTotals[]> {
    try {
      const where = (col: string, idCol: string, params: unknown[]): string => {
        const parts: string[] = [`${idCol} IS NOT NULL`];
        if (range) {
          parts.push(`${col} >= ?`, `${col} <= ?`);
          params.push(range.from, range.to);
        }
        if (campaignId) {
          parts.push(`${idCol} = ?`);
          params.push(campaignId);
        }
        return parts.join(' AND ');
      };
      const orderParams: unknown[] = [];
      const orders = this.db
        .prepare(
          `SELECT campaign_id, COUNT(*) AS order_count,
                  COALESCE(SUM(subtotal_cents - gift_card_sold_cents - donation_cents), 0) AS gross,
                  COALESCE(SUM(total_cents - tip_cents - gift_card_sold_cents - donation_cents), 0) AS net,
                  COALESCE(SUM(donation_cents), 0) AS donations
             FROM orders WHERE ${where('created_at', 'campaign_id', orderParams)} GROUP BY campaign_id`
        )
        .all(...orderParams) as DbRow[];
      const refundParams: unknown[] = [];
      const refunds = this.db
        .prepare(
          `SELECT o.campaign_id, COALESCE(SUM(r.total_cents), 0) AS refunded,
                  COALESCE(SUM((SELECT COALESCE(SUM(ri.line_total_cents), 0) FROM return_items ri
                                 WHERE ri.return_id = r.id AND ri.product_id = '${DONATION_LINE_ID}')), 0) AS donation_refunded
             FROM returns r JOIN orders o ON o.id = r.original_order_id
            WHERE r.status = 'completed' AND ${where('r.created_at', 'o.campaign_id', refundParams)} GROUP BY o.campaign_id`
        )
        .all(...refundParams) as DbRow[];
      return totalsFromRows(orders, refunds);
    } catch (error) {
      logger.error('Error getting campaign totals:', error);
      throw new DatabaseError('Failed to get campaign totals');
    }
  }

  async createVendor(input: NewVendor): Promise<Vendor> {
    return this.giftCardTransaction('create vendor', () => {
      const r = this.db
        .prepare(
          `INSERT INTO vendors (id, org_id, name, email, phone, external_source, external_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
        )
        .get(
          crypto.randomUUID(), PO_ORG_ID, input.name, input.email ?? null, input.phone ?? null,
          input.externalSource ?? null, input.externalId ?? null, Date.now()
        ) as DbRow;
      return vendorFromRow(r);
    });
  }

  async updateVendor(id: string, patch: Partial<NewVendor>): Promise<Vendor | null> {
    return this.giftCardTransaction('update vendor', () => {
      const current = this.db.prepare('SELECT * FROM vendors WHERE id = ?').get(id) as DbRow | undefined;
      if (!current) return null;
      const merged = { ...vendorFromRow(current), ...patch };
      const r = this.db
        .prepare('UPDATE vendors SET name = ?, email = ?, phone = ?, external_source = ?, external_id = ? WHERE id = ? RETURNING *')
        .get(merged.name, merged.email ?? null, merged.phone ?? null, merged.externalSource ?? null, merged.externalId ?? null, id) as DbRow;
      return vendorFromRow(r);
    });
  }

  async getVendor(id: string): Promise<Vendor | null> {
    try {
      const r = this.db.prepare('SELECT * FROM vendors WHERE id = ?').get(id) as DbRow | undefined;
      return r ? vendorFromRow(r) : null;
    } catch (error) {
      logger.error('Error reading vendor:', error);
      throw new DatabaseError('Failed to read vendor');
    }
  }

  async listVendors(): Promise<Vendor[]> {
    try {
      return (this.db.prepare('SELECT * FROM vendors ORDER BY name, id').all() as DbRow[]).map(vendorFromRow);
    } catch (error) {
      logger.error('Error listing vendors:', error);
      throw new DatabaseError('Failed to list vendors');
    }
  }

  async createPurchaseOrder(input: NewPurchaseOrder): Promise<PurchaseOrderDetail> {
    return this.giftCardTransaction('create purchase order', () => {
      this.requireVendor(input.vendorId);
      const counter = this.db
        .prepare(
          `INSERT INTO po_counters (org_id, next_number) VALUES (?, 2)
           ON CONFLICT (org_id) DO UPDATE SET next_number = next_number + 1
           RETURNING next_number - 1 AS number`
        )
        .get(PO_ORG_ID) as DbRow;
      const id = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO purchase_orders (id, org_id, number, vendor_id, expected_at, notes, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(id, PO_ORG_ID, counter.number, input.vendorId, input.expectedAt, input.notes, input.actorId, input.nowMs);
      this.insertPoLines(id, input.lines);
      return this.readPoDetail(this.readPo(id) as PurchaseOrder);
    });
  }

  async getLastPoVendors(variantIds: string[]): Promise<LastPoVendor[]> {
    try {
      if (variantIds.length === 0) return [];
      const rows = this.db
        .prepare(
          `SELECT l.variant_id, p.vendor_id, v.name AS vendor_name, l.unit_cost_cents
           FROM purchase_order_lines l
           JOIN purchase_orders p ON p.id = l.po_id JOIN vendors v ON v.id = p.vendor_id
           WHERE p.status <> 'cancelled' AND l.variant_id IN (${variantIds.map(() => '?').join(',')})
           ORDER BY p.number DESC`
        )
        .all(...variantIds) as DbRow[];
      return lastVendorsFromRows(rows);
    } catch (error) {
      logger.error('Error reading last purchase order vendors:', error);
      throw new DatabaseError('Failed to read last vendors');
    }
  }

  async getPurchaseOrder(id: string): Promise<PurchaseOrderDetail | null> {
    try {
      const po = this.readPo(id);
      return po ? this.readPoDetail(po) : null;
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
      if (filter.status) { where.push('p.status = ?'); params.push(filter.status); }
      if (filter.vendorId) { where.push('p.vendor_id = ?'); params.push(filter.vendorId); }
      const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
      const rows = this.db.prepare(`${PO_SELECT}${clause} ORDER BY p.number DESC LIMIT ? OFFSET ?`).all(...params, limit, offset) as DbRow[];
      const total = this.db.prepare(`SELECT COUNT(*) AS n FROM purchase_orders p${clause}`).get(...params) as DbRow;
      return { purchaseOrders: rows.map(purchaseOrderFromRow), total: Number(total.n) };
    } catch (error) {
      logger.error('Error listing purchase orders:', error);
      throw new DatabaseError('Failed to list purchase orders');
    }
  }

  async updatePurchaseOrder(id: string, patch: PurchaseOrderPatch): Promise<PurchaseOrderDetail> {
    return this.giftCardTransaction('update purchase order', () => {
      const before = this.readPo(id);
      if (!before) throw new NotFoundError('Purchase order');
      assertEditable(before);
      if (patch.vendorId !== undefined) this.requireVendor(patch.vendorId);
      this.db
        .prepare('UPDATE purchase_orders SET vendor_id = ?, expected_at = ?, notes = ? WHERE id = ?')
        .run(
          patch.vendorId ?? before.vendorId,
          patch.expectedAt === undefined ? before.expectedAt : patch.expectedAt,
          patch.notes === undefined ? before.notes : patch.notes,
          id
        );
      if (patch.lines) {
        this.db.prepare('DELETE FROM purchase_order_lines WHERE po_id = ?').run(id);
        this.insertPoLines(id, patch.lines);
      }
      return this.readPoDetail(this.readPo(id) as PurchaseOrder);
    });
  }

  /** Send, cancel or close. Only sending emits an event (`purchase_order.sent`). */
  async transitionPurchaseOrder(id: string, action: PoAction): Promise<PurchaseOrderDetail> {
    return this.giftCardTransaction('change purchase order status', () => {
      const before = this.readPo(id);
      if (!before) throw new NotFoundError('Purchase order');
      assertAction(before, action);
      this.db.prepare('UPDATE purchase_orders SET status = ? WHERE id = ?').run(action, id);
      const po = this.readPoDetail(this.readPo(id) as PurchaseOrder);
      if (action === 'sent') this.insertOutboxEvent('purchase_order.sent', purchaseOrderEventPayload(po));
      return po;
    });
  }

  /** Adds stock and records the cost for each line, then moves the status; all or nothing. */
  async receivePurchaseOrder(id: string, requested: ReceiveLine[]): Promise<ReceivedPurchaseOrder> {
    return this.giftCardTransaction('receive purchase order', () => {
      const before = this.readPo(id);
      if (!before) throw new NotFoundError('Purchase order');
      const plan = planReceive(before, this.readPoDetail(before).lines, requested);
      for (const { line, qty, unitCostCents } of plan.items) {
        const moved = this.db
          .prepare('UPDATE purchase_order_lines SET qty_received = qty_received + ? WHERE id = ? AND qty_received + ? <= qty_ordered')
          .run(qty, line.id, qty);
        const stocked = this.db
          .prepare('UPDATE product_variants SET stock = stock + ?, unit_cost_cents = ? WHERE id = ?')
          .run(qty, unitCostCents, line.variantId);
        if (moved.changes === 0) throw new ConflictError('Cannot receive more than was ordered', 'PO_OVER_RECEIVE');
        if (stocked.changes === 0) throw new ValidationError('A received product no longer exists');
      }
      this.db.prepare('UPDATE purchase_orders SET status = ? WHERE id = ?').run(plan.status, id);
      const po = this.readPoDetail(this.readPo(id) as PurchaseOrder);
      const receivedInFull = plan.status === 'received';
      if (receivedInFull) this.insertOutboxEvent('purchase_order.received', purchaseOrderEventPayload(po));
      return { purchaseOrder: po, receivedInFull };
    });
  }

  // ===== Service Operations =====
  async getAllServices(): Promise<DbRow[]> {
    try {
      const services = this.db
        .prepare('SELECT * FROM services ORDER BY name ASC')
        .all() as DbRow[];

      return services.map((s) => ({
        id: s.id,
        name: s.name,
        category: s.category,
        description: s.description,
        basePrice: centsToDollarsOrNull(s.base_price_cents),
        unitType: s.unit_type,
        isActive: s.is_active === 1,
        createdAt: s.created_at,
        updatedAt: s.updated_at,
      }));
    } catch (error) {
      logger.error('Error getting all services:', error);
      throw new DatabaseError('Failed to get services');
    }
  }

  async getServiceById(id: string): Promise<any | null> {
    try {
      const s = this.db
        .prepare('SELECT * FROM services WHERE id = ?')
        .get(id) as any;

      if (!s) {
        return null;
      }

      return {
        id: s.id,
        name: s.name,
        category: s.category,
        description: s.description,
        basePrice: centsToDollarsOrNull(s.base_price_cents),
        unitType: s.unit_type,
        isActive: s.is_active === 1,
        createdAt: s.created_at,
        updatedAt: s.updated_at,
      };
    } catch (error) {
      logger.error('Error getting service by ID:', error);
      throw new DatabaseError('Failed to get service');
    }
  }

  async createService(service: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const now = Date.now();
      const result = this.db
        .prepare(
          `INSERT INTO services (name, category, description, base_price_cents, unit_type, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          service.name,
          service.category,
          service.description,
          toCentsOrNull(service.basePrice),
          service.unitType || 'flat',
          service.isActive !== false ? 1 : 0,
          now,
          now
        );

      const s = this.db
        .prepare('SELECT * FROM services WHERE rowid = ?')
        .get(result.lastInsertRowid) as any;

      return {
        id: s.id,
        name: s.name,
        category: s.category,
        description: s.description,
        basePrice: centsToDollarsOrNull(s.base_price_cents),
        unitType: s.unit_type,
        isActive: s.is_active === 1,
        createdAt: s.created_at,
        updatedAt: s.updated_at,
      };
    } catch (error) {
      logger.error('Error creating service:', error);
      throw new DatabaseError('Failed to create service');
    }
  }

  async updateService(id: string, service: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    try {
      const now = Date.now();
      const existing = this.db
        .prepare('SELECT * FROM services WHERE id = ?')
        .get(id) as any;

      if (!existing) {
        return null;
      }

      this.db
        .prepare(
          `UPDATE services SET 
             name = COALESCE(?, name),
             category = COALESCE(?, category),
             description = COALESCE(?, description),
             base_price_cents = COALESCE(?, base_price_cents),
             unit_type = COALESCE(?, unit_type),
             is_active = COALESCE(?, is_active),
             updated_at = ?
           WHERE id = ?`
        )
        .run(
          service.name,
          service.category,
          service.description,
          toCentsOrNull(service.basePrice),
          service.unitType,
          service.isActive !== undefined ? (service.isActive ? 1 : 0) : null,
          now,
          id
        );

      const s = this.db
        .prepare('SELECT * FROM services WHERE id = ?')
        .get(id) as any;

      return {
        id: s.id,
        name: s.name,
        category: s.category,
        description: s.description,
        basePrice: centsToDollarsOrNull(s.base_price_cents),
        unitType: s.unit_type,
        isActive: s.is_active === 1,
        createdAt: s.created_at,
        updatedAt: s.updated_at,
      };
    } catch (error) {
      logger.error('Error updating service:', error);
      throw new DatabaseError('Failed to update service');
    }
  }

  async deleteService(id: string): Promise<boolean> {
    try {
      const result = this.db
        .prepare('DELETE FROM services WHERE id = ?')
        .run(id);
      return result.changes > 0;
    } catch (error) {
      logger.error('Error deleting service:', error);
      throw new DatabaseError('Failed to delete service');
    }
  }

  // ===== User Operations =====
  async getAllUsers(): Promise<DbRow[]> {
    try {
      const users = this.db
        .prepare('SELECT * FROM users ORDER BY name ASC')
        .all() as DbRow[];

      return users.map((u) => {
        // Get roles for user
        const roleIds = this.db
          .prepare('SELECT role_id FROM user_roles WHERE user_id = ?')
          .all(u.id) as DbRow[];
        
        const roles = [];
        for (const { role_id } of roleIds) {
          const role = this.db
            .prepare('SELECT * FROM roles WHERE id = ?')
            .get(role_id) as any;
          if (role) {
            roles.push({
              id: role.id,
              name: role.name,
              systemRole: role.system_role,
              permissions: JSON.parse(role.permissions || '{}'),
            });
          }
        }

        // Hand-picked, never `...u`: `SELECT *` above brings `pin_hash` with
        // it, and a spread would put every cashier's PIN hash on the wire.
        // Same projection as PostgresAdapter's `getAllUsers`.
        return {
          id: u.id,
          email: u.email,
          name: u.name,
          status: u.status,
          identityId: u.identity_id ?? null,
          roleIds: roleIds.map((r: Record<string, unknown>) => r.role_id as string),
          roles,
          pinSetAt: u.pin_set_at == null ? null : Number(u.pin_set_at),
          pinLockedUntil: u.pin_locked_until == null ? null : Number(u.pin_locked_until),
          canOverride: Boolean(u.can_override),
          // See the Postgres adapter: the password lockout's counterpart,
          // so the admin screen can offer both unlocks.
          passwordLockedUntil:
            u.password_locked_until == null ? null : Number(u.password_locked_until),
          lastLoginAt: u.last_login_at,
          createdAt: u.created_at,
        };
      });
    } catch (error) {
      logger.error('Error getting all users:', error);
      throw new DatabaseError('Failed to get users');
    }
  }

  async createUser(user: Record<string, unknown>): Promise<Record<string, unknown>> {
    // Built lazily (inside the caller's try) so a closed connection surfaces as DatabaseError.
    const transaction = () => this.db.transaction(() => {
      const now = Date.now();
      const result = this.db
        .prepare(
          `INSERT INTO users (email, password_hash, name, status, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(user.email, user.passwordHash, user.name, user.status || 'active', now);

      const newUser = this.db
        .prepare('SELECT * FROM users WHERE rowid = ?')
        .get(result.lastInsertRowid) as any;

      // Assign roles if provided
      if (Array.isArray(user.roleIds) && user.roleIds.length > 0) {
        for (const roleId of asRows(user.roleIds)) {
          this.db
            .prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)')
            .run(newUser.id, roleId);
        }
      }

      return {
        id: newUser.id,
        email: newUser.email,
        name: newUser.name,
        status: newUser.status,
        roleIds: user.roleIds || [],
        createdAt: newUser.created_at,
      };
    });

    try {
      return transaction()();
    } catch (error) {
      logger.error('Error creating user:', error);
      throw new DatabaseError('Failed to create user');
    }
  }

  async updateUser(id: string, user: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    // Built lazily (inside the caller's try) so a closed connection surfaces as DatabaseError.
    const transaction = () => this.db.transaction(() => {
      const existing = this.db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(id) as any;

      if (!existing) {
        return null;
      }

      const updates: string[] = [];
      const values: unknown[] = [];

      if (user.name !== undefined) {
        updates.push('name = ?');
        values.push(user.name);
      }
      if (user.email !== undefined) {
        updates.push('email = ?');
        values.push(user.email);
      }
      if (user.passwordHash !== undefined) {
        updates.push('password_hash = ?');
        values.push(user.passwordHash);
        updates.push('must_change_password = 0');
      }
      if (user.status !== undefined) {
        updates.push('status = ?');
        values.push(user.status);
      }
      // Whether this person may approve a manager override. Without a way to
      // set it, `can_override` would be false for everybody and the override
      // flow would be unreachable in production.
      if (user.canOverride !== undefined) {
        updates.push('can_override = ?');
        values.push(user.canOverride ? 1 : 0);
      }

      if (updates.length > 0) {
        values.push(id);
        this.db
          .prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`)
          .run(...values);
      }

      // Update roles if provided
      if (user.roleIds !== undefined) {
        this.db
          .prepare('DELETE FROM user_roles WHERE user_id = ?')
          .run(id);
        for (const roleId of asRows(user.roleIds)) {
          this.db
            .prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)')
            .run(id, roleId);
        }
      }

      const updatedUser = this.db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(id) as any;

      return {
        id: updatedUser.id,
        email: updatedUser.email,
        name: updatedUser.name,
        status: updatedUser.status,
        roleIds: user.roleIds || [],
        createdAt: updatedUser.created_at,
      };
    });

    try {
      return transaction()();
    } catch (error) {
      logger.error('Error updating user:', error);
      throw new DatabaseError('Failed to update user');
    }
  }

  async deleteUser(id: string): Promise<boolean> {
    try {
      const result = this.db
        .prepare('DELETE FROM users WHERE id = ?')
        .run(id);
      return result.changes > 0;
    } catch (error) {
      logger.error('Error deleting user:', error);
      throw new DatabaseError('Failed to delete user');
    }
  }

  // ===== Role Operations =====
  async getAllRoles(): Promise<DbRow[]> {
    try {
      const roles = this.db
        .prepare('SELECT * FROM roles ORDER BY name ASC')
        .all() as DbRow[];

      return roles.map((r) => ({
        id: r.id,
        name: r.name,
        systemRole: r.system_role,
        permissions: JSON.parse(r.permissions || '{}'),
      }));
    } catch (error) {
      logger.error('Error getting all roles:', error);
      throw new DatabaseError('Failed to get roles');
    }
  }

  async getRoleById(id: string): Promise<any | null> {
    try {
      const r = this.db
        .prepare('SELECT * FROM roles WHERE id = ?')
        .get(id) as any;

      if (!r) {
        return null;
      }

      return {
        id: r.id,
        name: r.name,
        systemRole: r.system_role,
        permissions: JSON.parse(r.permissions || '{}'),
      };
    } catch (error) {
      logger.error('Error getting role by ID:', error);
      throw new DatabaseError('Failed to get role');
    }
  }

  async createRole(role: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const result = this.db
        .prepare(
          `INSERT INTO roles (name, system_role, permissions)
           VALUES (?, ?, ?)`
        )
        .run(role.name, role.systemRole, JSON.stringify(role.permissions));

      const r = this.db
        .prepare('SELECT * FROM roles WHERE rowid = ?')
        .get(result.lastInsertRowid) as any;

      return {
        id: r.id,
        name: r.name,
        systemRole: r.system_role,
        permissions: JSON.parse(r.permissions || '{}'),
      };
    } catch (error) {
      logger.error('Error creating role:', error);
      throw new DatabaseError('Failed to create role');
    }
  }

  async updateRole(id: string, role: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    try {
      const existing = this.db
        .prepare('SELECT * FROM roles WHERE id = ?')
        .get(id) as any;

      if (!existing) {
        return null;
      }

      this.db
        .prepare(
          `UPDATE roles SET 
             name = COALESCE(?, name),
             system_role = COALESCE(?, system_role),
             permissions = COALESCE(?, permissions)
           WHERE id = ?`
        )
        .run(
          role.name,
          role.systemRole,
          role.permissions ? JSON.stringify(role.permissions) : null,
          id
        );

      const r = this.db
        .prepare('SELECT * FROM roles WHERE id = ?')
        .get(id) as any;

      return {
        id: r.id,
        name: r.name,
        systemRole: r.system_role,
        permissions: JSON.parse(r.permissions || '{}'),
      };
    } catch (error) {
      logger.error('Error updating role:', error);
      throw new DatabaseError('Failed to update role');
    }
  }

  async deleteRole(id: string): Promise<boolean> {
    try {
      const result = this.db
        .prepare('DELETE FROM roles WHERE id = ?')
        .run(id);
      return result.changes > 0;
    } catch (error) {
      logger.error('Error deleting role:', error);
      throw new DatabaseError('Failed to delete role');
    }
  }

  // ===== Settings Operations =====
  async getSettings(): Promise<any | null> {
    try {
      const s = this.db
        .prepare('SELECT * FROM settings WHERE id = 1')
        .get() as any;

      if (!s) {
        return null;
      }

      return {
        taxRateDefault: s.tax_rate_default,
        taxMode: s.tax_mode,
        taxRounding: s.tax_rounding,
        taxDefaultTaxable: s.tax_default_taxable !== 0,
        storeName: s.store_name,
        storeEmail: s.store_email,
        storePhone: s.store_phone,
        timezone: s.timezone,
        logoUrl: s.logo_url,
        iconUrl: s.icon_url,
        brandColor: s.brand_color,
        config: s.config ? JSON.parse(s.config) : {},
        // Receipt branding
        storeAddress: s.store_address,
        storeCity: s.store_city,
        storeState: s.store_state,
        storeZip: s.store_zip,
        storeNumber: s.store_number,
        receiptLogoUrl: s.receipt_logo_url,
        receiptHeaderText: s.receipt_header_text,
        receiptFooterText: s.receipt_footer_text,
        receiptShowLogo: s.receipt_show_logo !== 0,
        receiptShowBarcode: s.receipt_show_barcode !== 0,
        features: s.features ? JSON.parse(s.features) : {},
        providers: s.providers ? JSON.parse(s.providers) : {},
      };
    } catch (error) {
      logger.error('Error getting settings:', error);
      throw new DatabaseError('Failed to get settings');
    }
  }

  async updateSettings(settings: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      // Try to insert or update settings
      const existing = this.db
        .prepare('SELECT * FROM settings WHERE id = 1')
        .get();

      if (existing) {
        this.db
          .prepare(
            `UPDATE settings SET 
               tax_rate_default = COALESCE(?, tax_rate_default),
               store_name = COALESCE(?, store_name),
               store_email = COALESCE(?, store_email),
               store_phone = COALESCE(?, store_phone),
               timezone = COALESCE(?, timezone),
               logo_url = COALESCE(?, logo_url),
               icon_url = COALESCE(?, icon_url),
               brand_color = COALESCE(?, brand_color),
               config = COALESCE(?, config),
               store_address = COALESCE(?, store_address),
               store_city = COALESCE(?, store_city),
               store_state = COALESCE(?, store_state),
               store_zip = COALESCE(?, store_zip),
               store_number = COALESCE(?, store_number),
               receipt_logo_url = COALESCE(?, receipt_logo_url),
               receipt_header_text = COALESCE(?, receipt_header_text),
               receipt_footer_text = COALESCE(?, receipt_footer_text),
               receipt_show_logo = COALESCE(?, receipt_show_logo),
               receipt_show_barcode = COALESCE(?, receipt_show_barcode),
               features = COALESCE(?, features),
               providers = COALESCE(?, providers)
             WHERE id = 1`
          )
          .run(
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
            settings.receiptShowLogo !== undefined ? (settings.receiptShowLogo ? 1 : 0) : null,
            settings.receiptShowBarcode !== undefined ? (settings.receiptShowBarcode ? 1 : 0) : null,
            settings.features ? JSON.stringify(settings.features) : null,
            settings.providers ? JSON.stringify(settings.providers) : null
          );
      } else {
        this.db
          .prepare(
            `INSERT INTO settings (
              id, tax_rate_default, store_name, store_email, store_phone, timezone, 
              logo_url, icon_url, brand_color, config,
              store_address, store_city, store_state, store_zip, store_number,
              receipt_logo_url, receipt_header_text, receipt_footer_text, receipt_show_logo, receipt_show_barcode,
              features, providers
            ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            settings.taxRateDefault || 0,
            settings.storeName || 'StewardPOS',
            settings.storeEmail,
            settings.storePhone,
            settings.timezone || 'UTC',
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
            settings.receiptShowLogo !== false ? 1 : 0,
            settings.receiptShowBarcode !== false ? 1 : 0,
            JSON.stringify(settings.features ?? {}),
            JSON.stringify(settings.providers ?? {})
          );
      }

      const s = this.db
        .prepare('SELECT * FROM settings WHERE id = 1')
        .get() as any;

      return {
        taxRateDefault: s.tax_rate_default,
        storeName: s.store_name,
        storeEmail: s.store_email,
        storePhone: s.store_phone,
        timezone: s.timezone,
        logoUrl: s.logo_url,
        iconUrl: s.icon_url,
        brandColor: s.brand_color,
        config: s.config ? JSON.parse(s.config) : {},
        storeAddress: s.store_address,
        storeCity: s.store_city,
        storeState: s.store_state,
        storeZip: s.store_zip,
        storeNumber: s.store_number,
        receiptLogoUrl: s.receipt_logo_url,
        receiptHeaderText: s.receipt_header_text,
        receiptFooterText: s.receipt_footer_text,
        receiptShowLogo: s.receipt_show_logo !== 0,
        receiptShowBarcode: s.receipt_show_barcode !== 0,
        features: s.features ? JSON.parse(s.features) : {},
        providers: s.providers ? JSON.parse(s.providers) : {},
      };
    } catch (error) {
      logger.error('Error updating settings:', error);
      throw new DatabaseError('Failed to update settings');
    }
  }

  // ===== Audit Log Operations =====
  async createAuditLog(log: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const now = Date.now();
      const result = this.db
        .prepare(
          `INSERT INTO audit_logs (timestamp, user_id, actor_label, action, entity, entity_id, before, after)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          now,
          // `?? null` on both: better-sqlite3 refuses to bind `undefined`,
          // and an unattributed row is exactly the case where these arrive
          // missing rather than empty.
          (log.userId as string | null) ?? null,
          (log.actorLabel as string | null) ?? null,
          log.action,
          log.entity,
          log.entityId,
          log.before ? JSON.stringify(log.before) : null,
          log.after ? JSON.stringify(log.after) : null
        );

      const l = this.db
        .prepare('SELECT * FROM audit_logs WHERE rowid = ?')
        .get(result.lastInsertRowid) as any;

      return {
        id: l.id,
        timestamp: l.timestamp,
        userId: l.user_id,
        actorLabel: l.actor_label,
        action: l.action,
        entity: l.entity,
        entityId: l.entity_id,
        before: l.before ? JSON.parse(l.before) : null,
        after: l.after ? JSON.parse(l.after) : null,
      };
    } catch (error) {
      logger.error('Error creating audit log:', error);
      throw new DatabaseError('Failed to create audit log');
    }
  }

  /**
   * See the Postgres counterpart. `audit_logs.timestamp` is epoch milliseconds
   * here, so the date filters compare the parameter directly rather than going
   * through `to_timestamp`.
   */
  async getAuditLogs(options?: AuditLogQuery): Promise<{ logs: DbRow[]; total: number }> {
    try {
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (options?.userId) {
        conditions.push('al.user_id = ?');
        params.push(options.userId);
      }
      if (options?.entity) {
        conditions.push('al.entity = ?');
        params.push(options.entity);
      }
      if (options?.action) {
        conditions.push('al.action = ?');
        params.push(options.action);
      }
      if (options?.from !== undefined) {
        conditions.push('al.timestamp >= ?');
        params.push(options.from);
      }
      if (options?.to !== undefined) {
        conditions.push('al.timestamp <= ?');
        params.push(options.to);
      }

      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const counted = this.db
        .prepare(`SELECT COUNT(*) as total FROM audit_logs al ${where}`)
        .get(...params) as DbRow;

      const logs = this.db
        .prepare(
          `SELECT al.*, u.name as user_name, u.email as user_email
           FROM audit_logs al
           LEFT JOIN users u ON al.user_id = u.id
           ${where}
           ORDER BY al.timestamp DESC
           LIMIT ? OFFSET ?`
        )
        .all(...params, options?.limit ?? 50, options?.offset ?? 0) as DbRow[];

      return {
        total: Number(counted.total ?? 0),
        logs: logs.map((l) => ({
          id: l.id,
          timestamp: l.timestamp,
          userId: l.user_id,
          userName: l.user_name,
          userEmail: l.user_email,
          actorLabel: l.actor_label,
          action: l.action,
          entity: l.entity,
          entityId: l.entity_id,
          before: l.before ? JSON.parse(l.before) : null,
          after: l.after ? JSON.parse(l.after) : null,
        })),
      };
    } catch (error) {
      logger.error('Error getting audit logs:', error);
      throw new DatabaseError('Failed to get audit logs');
    }
  }

  // ===== Quote Operations =====
  async getAllQuotes(): Promise<DbRow[]> {
    try {
      const quotes = this.db
        .prepare(
          `SELECT q.*, c.name as customer_name, c.email as customer_email
           FROM quotes q
           LEFT JOIN customers c ON q.customer_id = c.id
           ORDER BY q.created_at DESC`
        )
        .all() as DbRow[];

      return quotes.map((q) => {
        const items = this.db
          .prepare(
            `SELECT qi.*, s.name as service_name
             FROM quote_items qi
             LEFT JOIN services s ON qi.service_id = s.id
             WHERE qi.quote_id = ?`
          )
          .all(q.id) as DbRow[];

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
          createdAt: q.created_at,
          expiresAt: q.expires_at,
          items: items.map(quoteItemFromRow),
        };
      });
    } catch (error) {
      logger.error('Error getting all quotes:', error);
      throw new DatabaseError('Failed to get quotes');
    }
  }

  async getQuoteById(id: string): Promise<any | null> {
    try {
      const q = this.db
        .prepare(
          `SELECT q.*, c.name as customer_name, c.email as customer_email
           FROM quotes q
           LEFT JOIN customers c ON q.customer_id = c.id
           WHERE q.id = ?`
        )
        .get(id) as any;

      if (!q) {
        return null;
      }

      const items = this.db
        .prepare(
          `SELECT qi.*, s.name as service_name
           FROM quote_items qi
           LEFT JOIN services s ON qi.service_id = s.id
           WHERE qi.quote_id = ?`
        )
        .all(id) as DbRow[];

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
        createdAt: q.created_at,
        expiresAt: q.expires_at,
        items: items.map(quoteItemFromRow),
      };
    } catch (error) {
      logger.error('Error getting quote by ID:', error);
      throw new DatabaseError('Failed to get quote');
    }
  }

  async getQuotesByCustomer(customerId: string): Promise<DbRow[]> {
    try {
      const quotes = this.db
        .prepare(
          `SELECT q.*, c.name as customer_name, c.email as customer_email
           FROM quotes q
           LEFT JOIN customers c ON q.customer_id = c.id
           WHERE q.customer_id = ?
           ORDER BY q.created_at DESC`
        )
        .all(customerId) as DbRow[];

      return quotes.map((q) => {
        const items = this.db
          .prepare(
            `SELECT qi.*, s.name as service_name
             FROM quote_items qi
             LEFT JOIN services s ON qi.service_id = s.id
             WHERE qi.quote_id = ?`
          )
          .all(q.id) as DbRow[];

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
          createdAt: q.created_at,
          expiresAt: q.expires_at,
          items: items.map(quoteItemFromRow),
        };
      });
    } catch (error) {
      logger.error('Error getting quotes by customer:', error);
      throw new DatabaseError('Failed to get quotes');
    }
  }

  async createQuote(quote: Record<string, unknown>): Promise<Record<string, unknown>> {
    // Built lazily (inside the caller's try) so a closed connection surfaces as DatabaseError.
    const transaction = () => this.db.transaction(() => {
      const now = Date.now();
      const quoteResult = this.db
        .prepare(
          `INSERT INTO quotes (customer_id, status, subtotal_cents, tax_total_cents, total_cents, notes, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          quote.customerId,
          quote.status || 'draft',
          toCents(Number(quote.subtotal)),
          toCents(Number(quote.taxTotal || 0)),
          toCents(Number(quote.total)),
          quote.notes,
          now,
          quote.expiresAt
        );

      const newQuote = this.db
        .prepare('SELECT * FROM quotes WHERE rowid = ?')
        .get(quoteResult.lastInsertRowid) as any;

      const items = [];
      if (Array.isArray(quote.items) && quote.items.length > 0) {
        for (const item of asRows(quote.items)) {
          const itemResult = this.db
            .prepare(
              `INSERT INTO quote_items (quote_id, service_id, description, quantity, unit_price_cents, line_total_cents, product_id, variant_id, modifier_option_ids, notes)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              newQuote.id,
              item.serviceId,
              item.description,
              item.quantity,
              toCents(Number(item.unitPrice)),
              toCents(Number(item.lineTotal)),
              ...quoteItemProductColumns(item)
            );

          const newItem = this.db
            .prepare('SELECT * FROM quote_items WHERE rowid = ?')
            .get(itemResult.lastInsertRowid) as any;

          items.push(quoteItemFromRow(newItem));
        }
      }

      return {
        id: newQuote.id,
        customerId: newQuote.customer_id,
        status: newQuote.status,
        subtotal: centsToDollars(newQuote.subtotal_cents),
        taxTotal: centsToDollars(newQuote.tax_total_cents),
        total: centsToDollars(newQuote.total_cents),
        notes: newQuote.notes,
        createdAt: newQuote.created_at,
        expiresAt: newQuote.expires_at,
        items,
      };
    });

    try {
      return transaction()();
    } catch (error) {
      logger.error('Error creating quote:', error);
      throw new DatabaseError('Failed to create quote');
    }
  }

  async updateQuote(id: string, quote: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    // Built lazily (inside the caller's try) so a closed connection surfaces as DatabaseError.
    const transaction = () => this.db.transaction(() => {
      const existing = this.db
        .prepare('SELECT * FROM quotes WHERE id = ?')
        .get(id) as any;

      if (!existing) {
        return false;
      }

      this.db
        .prepare(
          `UPDATE quotes SET
             customer_id = COALESCE(?, customer_id),
             status = COALESCE(?, status),
             subtotal_cents = COALESCE(?, subtotal_cents),
             tax_total_cents = COALESCE(?, tax_total_cents),
             total_cents = COALESCE(?, total_cents),
             notes = COALESCE(?, notes),
             expires_at = COALESCE(?, expires_at)
           WHERE id = ?`
        )
        .run(
          quote.customerId,
          quote.status,
          toCentsOrNull(quote.subtotal),
          toCentsOrNull(quote.taxTotal),
          toCentsOrNull(quote.total),
          quote.notes,
          quote.expiresAt,
          id
        );

      if (quote.items) {
        this.db.prepare('DELETE FROM quote_items WHERE quote_id = ?').run(id);
        for (const item of asRows(quote.items)) {
          this.db
            .prepare(
              `INSERT INTO quote_items (quote_id, service_id, description, quantity, unit_price_cents, line_total_cents, product_id, variant_id, modifier_option_ids, notes)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(id, item.serviceId, item.description, item.quantity, toCents(Number(item.unitPrice)), toCents(Number(item.lineTotal)), ...quoteItemProductColumns(item));
        }
      }

      return true;
    });

    try {
      // Read back after the commit: better-sqlite3 refuses a transaction that returns a promise.
      return transaction()() ? this.getQuoteById(id) : null;
    } catch (error) {
      logger.error('Error updating quote:', error);
      throw new DatabaseError('Failed to update quote');
    }
  }

  async updateQuoteStatus(id: string, status: string): Promise<any | null> {
    try {
      const result = this.db
        .prepare('UPDATE quotes SET status = ? WHERE id = ?')
        .run(status, id);

      if (result.changes === 0) {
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
      const result = this.db
        .prepare('DELETE FROM quotes WHERE id = ?')
        .run(id);
      return result.changes > 0;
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
      const orders = this.db
        .prepare(`SELECT * FROM orders WHERE ${column} = ? ORDER BY created_at DESC`)
        .all(value) as DbRow[];

      return orders.map((order) => {
        const items = this.db
          .prepare('SELECT * FROM order_items WHERE order_id = ?')
          .all(order.id) as DbRow[];

        return {
          ...mapOrderRow(order),
          items: items.map(mapOrderItemRow),
        };
      });
    } catch (error) {
      logger.error(`Error getting orders by ${column}:`, error);
      throw new DatabaseError('Failed to get orders');
    }
  }

  // ===== API Key Operations =====
  async getAllApiKeys(): Promise<DbRow[]> {
    try {
      const keys = this.db
        .prepare(
          `SELECT ak.*, u.name as created_by_name, u.email as created_by_email
           FROM api_keys ak
           LEFT JOIN users u ON ak.created_by = u.id
           ORDER BY ak.created_at DESC`
        )
        .all() as DbRow[];

      return keys.map((k) => ({
        id: k.id,
        name: k.name,
        description: k.description,
        keyPrefix: k.key_prefix,
        keyHash: k.key_hash,
        scopes: JSON.parse(k.scopes || '["read"]'),
        rateLimit: k.rate_limit,
        isActive: !!k.is_active,
        lastUsedAt: k.last_used_at,
        expiresAt: k.expires_at,
        createdBy: k.created_by,
        createdByName: k.created_by_name,
        createdByEmail: k.created_by_email,
        createdAt: k.created_at,
        updatedAt: k.updated_at,
      }));
    } catch (error) {
      logger.error('Error getting all API keys:', error);
      throw new DatabaseError('Failed to get API keys');
    }
  }

  async getApiKeyById(id: string): Promise<any | null> {
    try {
      const k = this.db
        .prepare(
          `SELECT ak.*, u.name as created_by_name, u.email as created_by_email
           FROM api_keys ak
           LEFT JOIN users u ON ak.created_by = u.id
           WHERE ak.id = ?`
        )
        .get(id) as any;

      if (!k) {
        return null;
      }

      return {
        id: k.id,
        name: k.name,
        description: k.description,
        keyPrefix: k.key_prefix,
        keyHash: k.key_hash,
        scopes: JSON.parse(k.scopes || '["read"]'),
        rateLimit: k.rate_limit,
        isActive: !!k.is_active,
        lastUsedAt: k.last_used_at,
        expiresAt: k.expires_at,
        createdBy: k.created_by,
        createdByName: k.created_by_name,
        createdByEmail: k.created_by_email,
        createdAt: k.created_at,
        updatedAt: k.updated_at,
      };
    } catch (error) {
      logger.error('Error getting API key by ID:', error);
      throw new DatabaseError('Failed to get API key');
    }
  }

  async getApiKeyByPrefix(prefix: string): Promise<any | null> {
    try {
      const k = this.db
        .prepare(`SELECT * FROM api_keys WHERE key_prefix = ? AND is_active = 1`)
        .get(prefix) as any;

      if (!k) {
        return null;
      }

      return {
        id: k.id,
        name: k.name,
        keyPrefix: k.key_prefix,
        keyHash: k.key_hash,
        scopes: JSON.parse(k.scopes || '["read"]'),
        rateLimit: k.rate_limit,
        isActive: !!k.is_active,
        expiresAt: k.expires_at,
      };
    } catch (error) {
      logger.error('Error getting API key by prefix:', error);
      throw new DatabaseError('Failed to get API key');
    }
  }

  async createApiKey(apiKey: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const now = Date.now();
      const id = crypto.randomUUID();

      this.db
        .prepare(
          `INSERT INTO api_keys (id, name, description, key_prefix, key_hash, scopes, rate_limit, expires_at, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          apiKey.name,
          apiKey.description,
          apiKey.keyPrefix,
          apiKey.keyHash,
          JSON.stringify(apiKey.scopes || ['read']),
          apiKey.rateLimit || 1000,
          apiKey.expiresAt,
          apiKey.createdBy,
          now,
          now
        );

      return {
        id,
        name: apiKey.name,
        description: apiKey.description,
        keyPrefix: apiKey.keyPrefix,
        scopes: apiKey.scopes || ['read'],
        rateLimit: apiKey.rateLimit || 1000,
        isActive: true,
        expiresAt: apiKey.expiresAt,
        createdBy: apiKey.createdBy,
        createdAt: now,
      };
    } catch (error) {
      logger.error('Error creating API key:', error);
      throw new DatabaseError('Failed to create API key');
    }
  }

  async updateApiKey(id: string, apiKey: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    try {
      const existing = this.db
        .prepare('SELECT * FROM api_keys WHERE id = ?')
        .get(id) as any;

      if (!existing) {
        return null;
      }

      this.db
        .prepare(
          `UPDATE api_keys SET
             name = COALESCE(?, name),
             description = COALESCE(?, description),
             scopes = COALESCE(?, scopes),
             rate_limit = COALESCE(?, rate_limit),
             is_active = COALESCE(?, is_active),
             expires_at = COALESCE(?, expires_at),
             updated_at = ?
           WHERE id = ?`
        )
        .run(
          apiKey.name,
          apiKey.description,
          apiKey.scopes ? JSON.stringify(apiKey.scopes) : null,
          apiKey.rateLimit,
          apiKey.isActive !== undefined ? (apiKey.isActive ? 1 : 0) : null,
          apiKey.expiresAt,
          Date.now(),
          id
        );

      return this.getApiKeyById(id);
    } catch (error) {
      logger.error('Error updating API key:', error);
      throw new DatabaseError('Failed to update API key');
    }
  }

  async updateApiKeyLastUsed(id: string): Promise<void> {
    try {
      this.db
        .prepare(`UPDATE api_keys SET last_used_at = ? WHERE id = ?`)
        .run(Date.now(), id);
    } catch (error) {
      logger.error('Error updating API key last used:', error);
    }
  }

  async deleteApiKey(id: string): Promise<boolean> {
    try {
      const result = this.db
        .prepare('DELETE FROM api_keys WHERE id = ?')
        .run(id);
      return result.changes > 0;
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

      if (filters?.status) {
        query += ' AND r.status = ?';
        params.push(filters.status);
      }
      if (filters?.startDate) {
        query += ' AND r.created_at >= ?';
        params.push(filters.startDate);
      }
      if (filters?.endDate) {
        query += ' AND r.created_at <= ?';
        params.push(filters.endDate);
      }
      if (filters?.customerId) {
        query += ' AND r.customer_id = ?';
        params.push(filters.customerId);
      }

      query += ' ORDER BY r.created_at DESC';

      const returns = this.db.prepare(query).all(...params) as DbRow[];

      return returns.map(r => this.mapReturnRow(r));
    } catch (error) {
      logger.error('Error getting all returns:', error);
      throw new DatabaseError('Failed to get returns');
    }
  }

  async getReturnById(id: string): Promise<any | null> {
    try {
      const row = this.db.prepare(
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
         WHERE r.id = ?`
      ).get(id) as any;

      if (!row) {
        return null;
      }

      // Get return items
      const items = this.db.prepare(
        'SELECT * FROM return_items WHERE return_id = ?'
      ).all(id) as DbRow[];

      const returnData = this.mapReturnRow(row);
      returnData.items = items.map(item => ({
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
        restocked: Boolean(item.restocked),
        restockedAt: item.restocked_at,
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
      const returns = this.db.prepare(
        `SELECT r.*, u.name as created_by_name
         FROM returns r
         LEFT JOIN users u ON r.created_by = u.id
         WHERE r.original_order_id = ?
         ORDER BY r.created_at DESC`
      ).all(orderId) as any[];

      const result = returns.map(r => this.mapReturnRow(r));

      // Items for every return in one query. See the Postgres adapter: this is
      // on the return path, where `originalOrderItemId` is what stops the same
      // order line being refunded twice.
      //
      // SQLite has no array parameter, so the placeholders are generated from
      // the id count — still one statement, and every value still bound.
      const returnIds = result.map(r => r.id as string);
      const itemsByReturn = new Map<string, unknown[]>();

      if (returnIds.length > 0) {
        const placeholders = returnIds.map(() => '?').join(', ');
        const items = this.db.prepare(
          `SELECT * FROM return_items WHERE return_id IN (${placeholders})`
        ).all(...returnIds) as DbRow[];

        for (const item of items) {
          const key = item.return_id as string;
          const bucket = itemsByReturn.get(key) ?? [];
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
          itemsByReturn.set(key, bucket);
        }
      }

      for (const ret of result) {
        ret.items = itemsByReturn.get(ret.id as string) ?? [];
      }

      return result;
    } catch (error) {
      logger.error('Error getting returns by order:', error);
      throw new DatabaseError('Failed to get returns');
    }
  }

  /** See the Postgres adapter: returns for many orders, without their items. */
  async getReturnSummariesByOrderIds(orderIds: string[]): Promise<DbRow[]> {
    if (orderIds.length === 0) return [];

    try {
      const placeholders = orderIds.map(() => '?').join(', ');
      const rows = this.db.prepare(
        `SELECT r.*, u.name as created_by_name
         FROM returns r
         LEFT JOIN users u ON r.created_by = u.id
         WHERE r.original_order_id IN (${placeholders})
         ORDER BY r.created_at DESC`
      ).all(...orderIds) as DbRow[];

      return rows.map(r => this.mapReturnRow(r));
    } catch (error) {
      logger.error('Error getting returns for orders:', error);
      throw new DatabaseError('Failed to get returns');
    }
  }

  async getReturnsByCustomer(customerId: string): Promise<any[]> {
    try {
      const returns = this.db.prepare(
        `SELECT r.*, o.total_cents as original_order_total_cents
         FROM returns r
         LEFT JOIN orders o ON r.original_order_id = o.id
         WHERE r.customer_id = ?
         ORDER BY r.created_at DESC`
      ).all(customerId) as any[];

      return returns.map(r => this.mapReturnRow(r));
    } catch (error) {
      logger.error('Error getting returns by customer:', error);
      throw new DatabaseError('Failed to get returns');
    }
  }

  async createReturn(returnData: any): Promise<any> {
    try {
      const returnId = crypto.randomUUID();
      // One transaction: the return, its lines and its negative tax rows land together or not at all.
      this.db.transaction(() => this.insertReturnRows(returnId, returnData))();
      return this.getReturnById(returnId);
    } catch (error) {
      logger.error('Error creating return:', error);
      throw new DatabaseError('Failed to create return');
    }
  }

  private insertReturnRows(returnId: string, returnData: any): void {
      // Insert return
      this.db.prepare(
        `INSERT INTO returns (
          id, original_order_id, return_number, return_type, status,
          customer_email, customer_phone, customer_id,
          subtotal_cents, tax_total_cents, total_cents,
          refund_method, refund_status,
          reason_code, reason_details, internal_notes,
          restock_items, restocking_fee_cents, created_by, created_at, updated_at,
          register_id, cashier_user_id, override_by_user_id, tip_cents
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        returnId,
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
        returnData.restockItems !== false ? 1 : 0,
        toCents(Number(returnData.restockingFee || 0)),
        returnData.createdBy,
        Date.now(),
        Date.now(),
        returnData.registerId ?? null,
        returnData.cashierUserId ?? null,
        returnData.overrideByUserId ?? null,
        toCents(Number(returnData.tip || 0))
      );

      // Negative per-rate rows, so the tax-by-rate report nets the refund against the sale.
      for (const t of (returnData.taxLines as OrderTaxLineInput[] | undefined) ?? []) {
        this.db
          .prepare(
            `INSERT INTO order_tax_lines (order_id, return_id, rate_id, name, rate_bps, taxable_cents, tax_cents)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(returnData.originalOrderId, returnId, t.rateId, t.name, t.rateBps, t.taxableCents, t.taxCents);
      }

      // Insert return items
      const insertItem = this.db.prepare(
        `INSERT INTO return_items (
          id, return_id, original_order_item_id, product_id, variant_id,
          name_snapshot, size, color,
          original_quantity, return_quantity,
          unit_price_cents, line_total_cents, condition, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const item of returnData.items || []) {
        insertItem.run(
          crypto.randomUUID(),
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
          item.notes
        );
      }

      this.insertOutboxEvent('order.refunded', {
        id: returnId,
        originalOrderId: returnData.originalOrderId,
        returnNumber: returnData.returnNumber,
        total: returnData.total,
      });
  }

  async updateReturnStatus(id: string, data: { status: string; internalNotes?: string; approvedBy?: string }): Promise<any | null> {
    try {
      this.db.prepare(
        `UPDATE returns SET
          status = ?,
          internal_notes = COALESCE(?, internal_notes),
          approved_by = COALESCE(?, approved_by),
          updated_at = ?
        WHERE id = ?`
      ).run(data.status, data.internalNotes, data.approvedBy, Date.now(), id);

      return this.getReturnById(id);
    } catch (error) {
      logger.error('Error updating return status:', error);
      throw new DatabaseError('Failed to update return status');
    }
  }

  async updateReturnRefundStatus(id: string, data: any): Promise<any | null> {
    try {
      this.db.prepare(
        `UPDATE returns SET
          refund_status = COALESCE(?, refund_status),
          refund_method = COALESCE(?, refund_method),
          refund_processed_at = COALESCE(?, refund_processed_at),
          store_credit_code = COALESCE(?, store_credit_code),
          store_credit_amount_cents = COALESCE(?, store_credit_amount_cents),
          updated_at = ?
        WHERE id = ?`
      ).run(
        data.refundStatus,
        data.refundMethod,
        data.refundProcessedAt,
        data.storeCreditCode,
        toCentsOrNull(data.storeCreditAmount),
        Date.now(),
        id
      );

      return this.getReturnById(id);
    } catch (error) {
      logger.error('Error updating return refund status:', error);
      throw new DatabaseError('Failed to update return refund status');
    }
  }

  async getReturnStats(filters?: { startDate?: number; endDate?: number }): Promise<any> {
    try {
      let query = `
        SELECT
          COUNT(*) as total_returns,
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed_returns,
          SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending_returns,
          SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejected_returns,
          COALESCE(SUM(CASE WHEN status = 'completed' THEN total_cents ELSE 0 END), 0) as total_refunded_cents,
          COALESCE(SUM(CASE WHEN refund_method = 'store_credit' THEN store_credit_amount_cents ELSE 0 END), 0) as total_store_credits_cents,
          COUNT(DISTINCT customer_id) as unique_customers
        FROM returns
        WHERE 1=1
      `;
      const params: unknown[] = [];

      if (filters?.startDate) {
        query += ' AND created_at >= ?';
        params.push(filters.startDate);
      }
      if (filters?.endDate) {
        query += ' AND created_at <= ?';
        params.push(filters.endDate);
      }

      const stats = this.db.prepare(query).get(...params) as any;

      return {
        totalReturns: stats.total_returns || 0,
        completedReturns: stats.completed_returns || 0,
        pendingReturns: stats.pending_returns || 0,
        rejectedReturns: stats.rejected_returns || 0,
        totalRefunded: centsToDollars(stats.total_refunded_cents ?? 0),
        totalStoreCredits: centsToDollars(stats.total_store_credits_cents ?? 0),
        uniqueCustomers: stats.unique_customers || 0,
      };
    } catch (error) {
      logger.error('Error getting return stats:', error);
      throw new DatabaseError('Failed to get return stats');
    }
  }

  async createRefundTransaction(data: any): Promise<any> {
    try {
      const id = crypto.randomUUID();
      const status = data.status || 'completed';
      this.db.prepare(
        `INSERT INTO refund_transactions (
          id, return_id, order_id, transaction_type, amount_cents, currency,
          payment_method, processor_transaction_id, processor_response,
          status, failure_reason, processed_by, created_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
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
        Date.now(),
        // Only a real completion time — see the Postgres adapter.
        status === 'completed' || status === 'succeeded' ? Date.now() : null
      );

      return mapRefundTransactionRow(
        this.db.prepare('SELECT * FROM refund_transactions WHERE id = ?').get(id) as DbRow
      );
    } catch (error) {
      logger.error('Error creating refund transaction:', error);
      throw new DatabaseError('Failed to create refund transaction');
    }
  }

  async createStoreCredit(data: any): Promise<any> {
    try {
      const id = crypto.randomUUID();
      this.db.prepare(
        `INSERT INTO store_credits (
          id, customer_id, customer_email, return_id, code,
          original_amount_cents, remaining_amount_cents, status, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        data.customerId,
        data.customerEmail,
        data.returnId,
        data.code,
        toCents(Number(data.originalAmount)),
        toCents(Number(data.remainingAmount)),
        data.status || 'active',
        data.expiresAt,
        Date.now()
      );

      return mapStoreCreditRow(
        this.db.prepare('SELECT * FROM store_credits WHERE id = ?').get(id) as DbRow
      );
    } catch (error) {
      logger.error('Error creating store credit:', error);
      throw new DatabaseError('Failed to create store credit');
    }
  }

  async getStoreCreditByCode(code: string): Promise<DbRow | null> {
    try {
      const row = this.db
        .prepare('SELECT * FROM store_credits WHERE UPPER(code) = UPPER(?)')
        .get(code) as DbRow | undefined;
      return row ? mapStoreCreditRow(row) : null;
    } catch (error) {
      logger.error('Error getting store credit:', error);
      throw new DatabaseError('Failed to get store credit');
    }
  }

  /**
   * Spend part or all of a store credit.
   *
   * The balance check is in the `WHERE` clause for the same reason as the
   * Postgres adapter: checking first and updating after lets two registers
   * spend the same code.
   */
  async redeemStoreCredit(code: string, amount: number, orderId?: string): Promise<DbRow | null> {
    try {
      const now = Date.now();
      const cents = toCents(amount);
      const result = this.db
        .prepare(
          `UPDATE store_credits
           SET remaining_amount_cents = remaining_amount_cents - ?,
               status = CASE WHEN remaining_amount_cents - ? <= 0 THEN 'used' ELSE status END,
               used_at = CASE WHEN remaining_amount_cents - ? <= 0 THEN ? ELSE used_at END,
               used_order_id = COALESCE(?, used_order_id)
           WHERE UPPER(code) = UPPER(?)
             AND status = 'active'
             AND remaining_amount_cents >= ?
             AND (expires_at IS NULL OR expires_at > ?)`
        )
        .run(cents, cents, cents, now, orderId ?? null, code, cents, now);

      if (result.changes === 0) return null;
      return this.getStoreCreditByCode(code);
    } catch (error) {
      logger.error('Error redeeming store credit:', error);
      throw new DatabaseError('Failed to redeem store credit');
    }
  }

  async restockReturnItems(returnId: string, itemIds?: string[]): Promise<any[]> {
    try {
      // Get items to restock
      let query = 'SELECT * FROM return_items WHERE return_id = ? AND restocked = 0';
      const params: any[] = [returnId];

      const items = this.db.prepare(query).all(...params) as any[];
      const restockedItems: any[] = [];

      for (const item of items) {
        if (itemIds && itemIds.length > 0 && !itemIds.includes(item.id)) {
          continue;
        }

        // Update stock in product_variants
        if (item.variant_id) {
          this.db.prepare(
            'UPDATE product_variants SET stock = stock + ? WHERE id = ?'
          ).run(item.return_quantity, item.variant_id);
        }

        // Mark item as restocked
        this.db.prepare(
          'UPDATE return_items SET restocked = 1, restocked_at = ? WHERE id = ?'
        ).run(Date.now(), item.id);

        restockedItems.push({
          id: item.id,
          productId: item.product_id,
          variantId: item.variant_id,
          nameSnapshot: item.name_snapshot,
          quantity: item.return_quantity,
        });
      }

      return restockedItems;
    } catch (error) {
      logger.error('Error restocking return items:', error);
      throw new DatabaseError('Failed to restock items');
    }
  }

  // Receipt email logging
  async createMessageLog(entry: MessageLogEntry): Promise<void> {
    try {
      this.db.prepare(
        `INSERT INTO message_log (id, channel, template, recipient, status, provider_message_id, error, created_at, via)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        entry.channel,
        entry.template,
        entry.recipient,
        entry.status,
        entry.providerMessageId ?? null,
        entry.error ?? null,
        Date.now(),
        entry.via ?? null
      );
    } catch (error) {
      logger.error('Error writing message log:', error);
      throw new DatabaseError('Failed to write message log');
    }
  }

  async countPlatformMessagesSince(channel: 'email' | 'sms', since: Date): Promise<number> {
    try {
      const row = this.db
        .prepare(`SELECT COUNT(*) AS n FROM message_log WHERE channel = ? AND via = 'platform' AND status = 'sent' AND created_at >= ?`)
        .get(channel, since.getTime()) as { n: number };
      return row.n;
    } catch (error) {
      logger.error('Error counting platform messages:', error);
      throw new DatabaseError('Failed to count platform messages');
    }
  }

  async getMessageLogs(limit: number, offset: number): Promise<DbRow[]> {
    try {
      const rows = this.db
        .prepare('SELECT * FROM message_log ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?')
        .all(limit, offset) as DbRow[];
      return rows.map(mapMessageLogRow);
    } catch (error) {
      logger.error('Error getting message logs:', error);
      throw new DatabaseError('Failed to get message logs');
    }
  }

  async getMessageTemplates(): Promise<MessageTemplateRow[]> {
    try {
      const rows = this.db.prepare('SELECT key, channel, subject, body, enabled FROM message_templates').all() as DbRow[];
      return rows.map(mapMessageTemplateRow);
    } catch (error) {
      logger.error('Error getting message templates:', error);
      throw new DatabaseError('Failed to get message templates');
    }
  }

  async upsertMessageTemplate(t: MessageTemplateRow): Promise<void> {
    try {
      this.db.prepare(
        `INSERT INTO message_templates (id, key, channel, subject, body, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (org_id, key, channel)
         DO UPDATE SET subject = excluded.subject, body = excluded.body, enabled = excluded.enabled, updated_at = excluded.updated_at`
      ).run(crypto.randomUUID(), t.key, t.channel, t.subject, t.body, t.enabled ? 1 : 0, Date.now());
    } catch (error) {
      logger.error('Error saving message template:', error);
      throw new DatabaseError('Failed to save message template');
    }
  }

  // SMS consent
  async getSmsConsent(phone: string): Promise<'opted_in' | 'opted_out' | null> {
    try {
      const row = this.db.prepare('SELECT status FROM sms_consent WHERE phone = ?').get(phone) as
        | { status: 'opted_in' | 'opted_out' }
        | undefined;
      return row?.status ?? null;
    } catch (error) {
      logger.error('Error getting SMS consent:', error);
      throw new DatabaseError('Failed to get SMS consent');
    }
  }

  async listSmsConsent(): Promise<Array<{ phone: string; status: 'opted_in' | 'opted_out' }>> {
    try {
      return this.db.prepare('SELECT phone, status FROM sms_consent').all() as Array<{
        phone: string;
        status: 'opted_in' | 'opted_out';
      }>;
    } catch (error) {
      logger.error('Error listing SMS consent:', error);
      throw new DatabaseError('Failed to list SMS consent');
    }
  }

  async setSmsConsent(phone: string, status: 'opted_in' | 'opted_out', source: string): Promise<void> {
    try {
      this.db.prepare(
        `INSERT INTO sms_consent (id, phone, status, source, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (org_id, phone) DO UPDATE SET status = excluded.status, source = excluded.source, updated_at = excluded.updated_at`
      ).run(crypto.randomUUID(), phone, status, source, Date.now());
    } catch (error) {
      logger.error('Error setting SMS consent:', error);
      throw new DatabaseError('Failed to set SMS consent');
    }
  }

  async logReceiptEmail(data: any): Promise<any> {
    try {
      const id = crypto.randomUUID();
      this.db.prepare(
        `INSERT INTO receipt_emails (
          id, order_id, return_id, recipient_email, subject, receipt_type, status, sent_by, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        data.orderId,
        data.returnId,
        data.recipientEmail,
        data.subject,
        data.receiptType,
        data.status || 'sent',
        data.sentBy,
        Date.now()
      );

      return this.db.prepare('SELECT * FROM receipt_emails WHERE id = ?').get(id);
    } catch (error) {
      logger.error('Error logging receipt email:', error);
      throw new DatabaseError('Failed to log receipt email');
    }
  }

  async getReceiptEmailHistory(orderId: string): Promise<any[]> {
    try {
      const rows = this.db.prepare(
        `SELECT re.*, u.name as sent_by_name
         FROM receipt_emails re
         LEFT JOIN users u ON re.sent_by = u.id
         WHERE re.order_id = ?
         ORDER BY re.sent_at DESC`
      ).all(orderId) as any[];

      return rows.map(r => ({
        id: r.id,
        orderId: r.order_id,
        recipientEmail: r.recipient_email,
        subject: r.subject,
        receiptType: r.receipt_type,
        status: r.status,
        sentBy: r.sent_by,
        sentByName: r.sent_by_name,
        sentAt: r.sent_at,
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
               (SELECT COUNT(*) FROM order_items WHERE order_id = o.id) as item_count
        FROM orders o
        WHERE 1=1
      `;
      const params: unknown[] = [];

      if (filters.query) {
        // See the Postgres adapter. SQLite needs the ESCAPE clause spelled out,
        // having no default escape character of its own.
        query += " AND (o.id LIKE ? ESCAPE '\\' OR o.customer_email LIKE ? ESCAPE '\\')";
        const like = `%${escapeLike(filters.query)}%`;
        params.push(like, like);
      }
      if (filters.startDate) {
        query += ' AND o.created_at >= ?';
        params.push(filters.startDate);
      }
      if (filters.endDate) {
        query += ' AND o.created_at <= ?';
        params.push(filters.endDate);
      }
      if (filters.customerEmail) {
        query += ' AND o.customer_email = ?';
        params.push(filters.customerEmail);
      }
      if (filters.minAmount !== undefined) {
        query += ' AND o.total_cents >= ?';
        params.push(toCents(Number(filters.minAmount)));
      }
      if (filters.maxAmount !== undefined) {
        query += ' AND o.total_cents <= ?';
        params.push(toCents(Number(filters.maxAmount)));
      }
      if (filters.paymentMethod) {
        query += ' AND o.payment_method = ?';
        params.push(filters.paymentMethod);
      }
      // 'instore' is the sales rung at a register (no external source); anything else names a sender.
      if (filters.source === 'instore') {
        query += ' AND o.external_source IS NULL';
      } else if (filters.source) {
        query += ' AND o.external_source = ?';
        params.push(filters.source);
      }

      if (filters.campaignId) {
        query += ' AND o.campaign_id = ?';
        params.push(filters.campaignId);
      }

      query += ' ORDER BY o.created_at DESC';

      if (filters.limit) {
        query += ' LIMIT ?';
        params.push(filters.limit);
      }
      if (filters.offset) {
        query += ' OFFSET ?';
        params.push(filters.offset);
      }

      const orders = this.db.prepare(query).all(...params) as any[];

      return orders.map(order => ({
        ...mapOrderRow(order),
        itemCount: order.item_count,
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
      refundProcessedAt: row.refund_processed_at,
      refundReference: row.refund_reference,
      storeCreditAmount: centsToDollars(row.store_credit_amount_cents ?? 0),
      storeCreditCode: row.store_credit_code,
      reasonCode: row.reason_code,
      reasonDetails: row.reason_details,
      internalNotes: row.internal_notes,
      restockItems: Boolean(row.restock_items),
      restockingFee: centsToDollars(row.restocking_fee_cents ?? 0),
      createdBy: row.created_by,
      createdByName: row.created_by_name,
      approvedBy: row.approved_by,
      approvedByName: row.approved_by_name,
      originalOrderTotal: centsToDollarsOrNull(row.original_order_total_cents),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      registerId: row.register_id ?? null,
      cashierUserId: row.cashier_user_id ?? null,
      overrideByUserId: row.override_by_user_id ?? null,
    };
  }

  // ===== Discount Types Operations =====
  
  async getAllDiscountTypes(): Promise<any[]> {
    try {
      const rows = this.db.prepare('SELECT * FROM discount_types ORDER BY display_order, name').all() as any[];
      return rows.map(r => this.mapDiscountTypeRow(r));
    } catch (error) {
      logger.error('Error getting discount types:', error);
      throw new DatabaseError('Failed to get discount types');
    }
  }

  async getDiscountTypesForPOS(): Promise<any[]> {
    try {
      const rows = this.db.prepare(
        'SELECT * FROM discount_types WHERE is_active = 1 AND show_in_pos = 1 ORDER BY display_order, name'
      ).all() as any[];
      return rows.map(r => this.mapDiscountTypeRow(r));
    } catch (error) {
      logger.error('Error getting POS discount types:', error);
      throw new DatabaseError('Failed to get discount types');
    }
  }

  async getDiscountTypeById(id: string): Promise<any | null> {
    try {
      const row = this.db.prepare('SELECT * FROM discount_types WHERE id = ?').get(id) as any;
      return row ? this.mapDiscountTypeRow(row) : null;
    } catch (error) {
      logger.error('Error getting discount type:', error);
      throw new DatabaseError('Failed to get discount type');
    }
  }

  async createDiscountType(data: any): Promise<any> {
    try {
      const id = crypto.randomUUID();
      this.db.prepare(
        `INSERT INTO discount_types (
          id, name, description, code, discount_type, discount_value_scaled,
          min_purchase_cents, max_discount_cents, applies_to, applicable_ids,
          requires_approval, approval_threshold_cents, requires_employee_id,
          display_order, color, icon, show_in_pos, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id, data.name, data.description, data.code, data.discountType, toCents(Number(data.discountValue)),
        toCents(Number(data.minPurchase || 0)), toCentsOrNull(data.maxDiscount), data.appliesTo || 'all', 
        JSON.stringify(data.applicableIds || []),
        data.requiresApproval ? 1 : 0, toCentsOrNull(data.approvalThreshold), data.requiresEmployeeId ? 1 : 0,
        data.displayOrder || 0, data.color || 'gray', data.icon, 
        data.showInPos !== false ? 1 : 0, data.isActive !== false ? 1 : 0,
        Date.now(), Date.now()
      );
      return this.getDiscountTypeById(id);
    } catch (error) {
      logger.error('Error creating discount type:', error);
      throw new DatabaseError('Failed to create discount type');
    }
  }

  async updateDiscountType(id: string, data: any): Promise<any | null> {
    try {
      const fields: string[] = [];
      const values: unknown[] = [];

      if (data.name !== undefined) { fields.push('name = ?'); values.push(data.name); }
      if (data.description !== undefined) { fields.push('description = ?'); values.push(data.description); }
      if (data.code !== undefined) { fields.push('code = ?'); values.push(data.code); }
      if (data.discountType !== undefined) { fields.push('discount_type = ?'); values.push(data.discountType); }
      if (data.discountValue !== undefined) { fields.push('discount_value_scaled = ?'); values.push(toCentsOrNull(data.discountValue)); }
      if (data.minPurchase !== undefined) { fields.push('min_purchase_cents = ?'); values.push(toCentsOrNull(data.minPurchase)); }
      if (data.maxDiscount !== undefined) { fields.push('max_discount_cents = ?'); values.push(toCentsOrNull(data.maxDiscount)); }
      if (data.appliesTo !== undefined) { fields.push('applies_to = ?'); values.push(data.appliesTo); }
      if (data.applicableIds !== undefined) { fields.push('applicable_ids = ?'); values.push(JSON.stringify(data.applicableIds)); }
      if (data.requiresApproval !== undefined) { fields.push('requires_approval = ?'); values.push(data.requiresApproval ? 1 : 0); }
      if (data.approvalThreshold !== undefined) { fields.push('approval_threshold_cents = ?'); values.push(toCentsOrNull(data.approvalThreshold)); }
      if (data.requiresEmployeeId !== undefined) { fields.push('requires_employee_id = ?'); values.push(data.requiresEmployeeId ? 1 : 0); }
      if (data.displayOrder !== undefined) { fields.push('display_order = ?'); values.push(data.displayOrder); }
      if (data.color !== undefined) { fields.push('color = ?'); values.push(data.color); }
      if (data.icon !== undefined) { fields.push('icon = ?'); values.push(data.icon); }
      if (data.showInPos !== undefined) { fields.push('show_in_pos = ?'); values.push(data.showInPos ? 1 : 0); }
      if (data.isActive !== undefined) { fields.push('is_active = ?'); values.push(data.isActive ? 1 : 0); }

      if (fields.length === 0) return this.getDiscountTypeById(id);

      fields.push('updated_at = ?');
      values.push(Date.now());
      values.push(id);

      this.db.prepare(`UPDATE discount_types SET ${fields.join(', ')} WHERE id = ?`).run(...values);
      return this.getDiscountTypeById(id);
    } catch (error) {
      logger.error('Error updating discount type:', error);
      throw new DatabaseError('Failed to update discount type');
    }
  }

  async deleteDiscountType(id: string): Promise<boolean> {
    try {
      const result = this.db.prepare('DELETE FROM discount_types WHERE id = ?').run(id);
      return result.changes > 0;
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
      applicableIds: row.applicable_ids ? JSON.parse(row.applicable_ids) : [],
      requiresApproval: Boolean(row.requires_approval),
      approvalThreshold: centsToDollarsOrNull(row.approval_threshold_cents),
      requiresEmployeeId: Boolean(row.requires_employee_id),
      displayOrder: row.display_order,
      color: row.color,
      icon: row.icon,
      showInPos: Boolean(row.show_in_pos),
      isActive: Boolean(row.is_active),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  // ===== Promo Codes Operations =====

  async getAllPromoCodes(): Promise<any[]> {
    try {
      const rows = this.db.prepare(
        `SELECT pc.*, u.name as created_by_name 
         FROM promo_codes pc 
         LEFT JOIN users u ON pc.created_by = u.id 
         ORDER BY pc.created_at DESC`
      ).all() as any[];
      return rows.map(r => this.mapPromoCodeRow(r));
    } catch (error) {
      logger.error('Error getting promo codes:', error);
      throw new DatabaseError('Failed to get promo codes');
    }
  }

  async getPromoCodeById(id: string): Promise<any | null> {
    try {
      const row = this.db.prepare('SELECT * FROM promo_codes WHERE id = ?').get(id) as any;
      return row ? this.mapPromoCodeRow(row) : null;
    } catch (error) {
      logger.error('Error getting promo code:', error);
      throw new DatabaseError('Failed to get promo code');
    }
  }

  async getPromoCodeByCode(code: string): Promise<any | null> {
    try {
      const row = this.db.prepare('SELECT * FROM promo_codes WHERE UPPER(code) = ?').get(code.toUpperCase()) as any;
      return row ? this.mapPromoCodeRow(row) : null;
    } catch (error) {
      logger.error('Error getting promo code by code:', error);
      throw new DatabaseError('Failed to get promo code');
    }
  }

  async createPromoCode(data: any): Promise<any> {
    try {
      const id = crypto.randomUUID();
      this.db.prepare(
        `INSERT INTO promo_codes (
          id, code, name, description, discount_type, discount_value_scaled,
          buy_quantity, get_quantity, get_product_id,
          min_purchase_cents, max_discount_cents, min_items,
          applies_to, applicable_ids, excluded_ids,
          first_order_only, specific_customers, customer_groups,
          max_uses, max_uses_per_customer, current_uses,
          starts_at, expires_at, stackable, priority, is_active, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id, data.code.toUpperCase(), data.name, data.description, data.discountType, toCents(Number(data.discountValue)),
        data.buyQuantity, data.getQuantity, data.getProductId,
        toCents(Number(data.minPurchase || 0)), toCentsOrNull(data.maxDiscount), data.minItems || 0,
        data.appliesTo || 'all', JSON.stringify(data.applicableIds || []), JSON.stringify(data.excludedIds || []),
        data.firstOrderOnly ? 1 : 0, JSON.stringify(data.specificCustomers || []), JSON.stringify(data.customerGroups || []),
        data.maxUses, data.maxUsesPerCustomer || 1, 0,
        new Date(data.startsAt).getTime(), data.expiresAt ? new Date(data.expiresAt).getTime() : null,
        data.stackable ? 1 : 0, data.priority || 0, data.isActive !== false ? 1 : 0, data.createdBy,
        Date.now(), Date.now()
      );
      return this.getPromoCodeById(id);
    } catch (error) {
      logger.error('Error creating promo code:', error);
      throw new DatabaseError('Failed to create promo code');
    }
  }

  async updatePromoCode(id: string, data: any): Promise<any | null> {
    try {
      const fields: string[] = [];
      const values: unknown[] = [];

      if (data.code !== undefined) { fields.push('code = ?'); values.push(data.code.toUpperCase()); }
      if (data.name !== undefined) { fields.push('name = ?'); values.push(data.name); }
      if (data.description !== undefined) { fields.push('description = ?'); values.push(data.description); }
      if (data.discountType !== undefined) { fields.push('discount_type = ?'); values.push(data.discountType); }
      if (data.discountValue !== undefined) { fields.push('discount_value_scaled = ?'); values.push(toCentsOrNull(data.discountValue)); }
      if (data.minPurchase !== undefined) { fields.push('min_purchase_cents = ?'); values.push(toCentsOrNull(data.minPurchase)); }
      if (data.maxDiscount !== undefined) { fields.push('max_discount_cents = ?'); values.push(toCentsOrNull(data.maxDiscount)); }
      if (data.maxUses !== undefined) { fields.push('max_uses = ?'); values.push(data.maxUses); }
      if (data.maxUsesPerCustomer !== undefined) { fields.push('max_uses_per_customer = ?'); values.push(data.maxUsesPerCustomer); }
      if (data.startsAt !== undefined) { fields.push('starts_at = ?'); values.push(new Date(data.startsAt).getTime()); }
      if (data.expiresAt !== undefined) { fields.push('expires_at = ?'); values.push(data.expiresAt ? new Date(data.expiresAt).getTime() : null); }
      if (data.isActive !== undefined) { fields.push('is_active = ?'); values.push(data.isActive ? 1 : 0); }
      if (data.stackable !== undefined) { fields.push('stackable = ?'); values.push(data.stackable ? 1 : 0); }
      if (data.minItems !== undefined) { fields.push('min_items = ?'); values.push(data.minItems); }
      if (data.firstOrderOnly !== undefined) { fields.push('first_order_only = ?'); values.push(data.firstOrderOnly ? 1 : 0); }
      if (data.specificCustomers !== undefined) { fields.push('specific_customers = ?'); values.push(JSON.stringify(data.specificCustomers || [])); }
      if (data.appliesTo !== undefined) { fields.push('applies_to = ?'); values.push(data.appliesTo); }
      if (data.applicableIds !== undefined) { fields.push('applicable_ids = ?'); values.push(JSON.stringify(data.applicableIds || [])); }
      if (data.excludedIds !== undefined) { fields.push('excluded_ids = ?'); values.push(JSON.stringify(data.excludedIds || [])); }
      if (data.buyQuantity !== undefined) { fields.push('buy_quantity = ?'); values.push(data.buyQuantity); }
      if (data.getQuantity !== undefined) { fields.push('get_quantity = ?'); values.push(data.getQuantity); }
      if (data.getProductId !== undefined) { fields.push('get_product_id = ?'); values.push(data.getProductId); }
      if (data.customerGroups !== undefined) { fields.push('customer_groups = ?'); values.push(JSON.stringify(data.customerGroups || [])); }
      if (data.priority !== undefined) { fields.push('priority = ?'); values.push(data.priority); }

      if (fields.length === 0) return this.getPromoCodeById(id);

      fields.push('updated_at = ?');
      values.push(Date.now());
      values.push(id);

      this.db.prepare(`UPDATE promo_codes SET ${fields.join(', ')} WHERE id = ?`).run(...values);
      return this.getPromoCodeById(id);
    } catch (error) {
      logger.error('Error updating promo code:', error);
      throw new DatabaseError('Failed to update promo code');
    }
  }

  async deletePromoCode(id: string): Promise<boolean> {
    try {
      const result = this.db.prepare('DELETE FROM promo_codes WHERE id = ?').run(id);
      return result.changes > 0;
    } catch (error) {
      logger.error('Error deleting promo code:', error);
      throw new DatabaseError('Failed to delete promo code');
    }
  }

  async incrementPromoCodeUsage(id: string): Promise<void> {
    try {
      this.db.prepare(
        'UPDATE promo_codes SET current_uses = current_uses + 1, updated_at = ? WHERE id = ?'
      ).run(Date.now(), id);
    } catch (error) {
      logger.error('Error incrementing promo code usage:', error);
      throw new DatabaseError('Failed to increment promo code usage');
    }
  }

  async getPromoCodeUsageByCustomer(promoCodeId: string, customerId: string): Promise<number> {
    try {
      const result = this.db.prepare(
        'SELECT COUNT(*) as count FROM discount_usage WHERE promo_code_id = ? AND customer_id = ?'
      ).get(promoCodeId, customerId) as any;
      return result?.count || 0;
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
      applicableIds: row.applicable_ids ? JSON.parse(row.applicable_ids) : [],
      excludedIds: row.excluded_ids ? JSON.parse(row.excluded_ids) : [],
      firstOrderOnly: Boolean(row.first_order_only),
      specificCustomers: row.specific_customers ? JSON.parse(row.specific_customers) : [],
      customerGroups: row.customer_groups ? JSON.parse(row.customer_groups) : [],
      maxUses: row.max_uses,
      maxUsesPerCustomer: row.max_uses_per_customer,
      currentUses: row.current_uses || 0,
      startsAt: row.starts_at,
      expiresAt: row.expires_at,
      stackable: Boolean(row.stackable),
      priority: row.priority,
      isActive: Boolean(row.is_active),
      createdBy: row.created_by,
      createdByName: row.created_by_name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  // ===== Employee Discounts Operations =====

  async getAllEmployeeDiscounts(): Promise<any[]> {
    try {
      const rows = this.db.prepare(
        `SELECT ed.*, u.name as user_name, u.email as user_email, a.name as approved_by_name
         FROM employee_discounts ed
         LEFT JOIN users u ON ed.user_id = u.id
         LEFT JOIN users a ON ed.approved_by = a.id
         ORDER BY ed.created_at DESC`
      ).all() as any[];
      return rows.map(r => this.mapEmployeeDiscountRow(r));
    } catch (error) {
      logger.error('Error getting employee discounts:', error);
      throw new DatabaseError('Failed to get employee discounts');
    }
  }

  async getEmployeeDiscountByUser(userId: string): Promise<any | null> {
    try {
      const row = this.db.prepare(
        `SELECT ed.*, u.name as user_name, u.email as user_email
         FROM employee_discounts ed
         LEFT JOIN users u ON ed.user_id = u.id
         WHERE ed.user_id = ?`
      ).get(userId) as any;
      return row ? this.mapEmployeeDiscountRow(row) : null;
    } catch (error) {
      logger.error('Error getting employee discount:', error);
      throw new DatabaseError('Failed to get employee discount');
    }
  }

  async upsertEmployeeDiscount(data: any): Promise<any> {
    try {
      // Check if exists
      const existing = await this.getEmployeeDiscountByUser(data.userId);
      
      if (existing) {
        // Update
        this.db.prepare(
          `UPDATE employee_discounts SET
            discount_percentage = ?, max_discount_amount_cents = ?,
            requires_manager_approval_above_cents = ?, allowed_categories = ?,
            is_active = ?, approved_by = ?, approved_at = ?, updated_at = ?
          WHERE user_id = ?`
        ).run(
          data.discountPercentage || 10, toCentsOrNull(data.maxDiscountAmount),
          toCentsOrNull(data.requiresManagerApprovalAbove), JSON.stringify(data.allowedCategories || []),
          data.isActive !== false ? 1 : 0, data.approvedBy, data.approvedAt, Date.now(),
          data.userId
        );
      } else {
        // Insert
        const id = crypto.randomUUID();
        this.db.prepare(
          `INSERT INTO employee_discounts (
            id, user_id, discount_percentage, max_discount_amount_cents,
            requires_manager_approval_above_cents, allowed_categories,
            is_active, approved_by, approved_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id, data.userId, data.discountPercentage || 10, toCentsOrNull(data.maxDiscountAmount),
          toCentsOrNull(data.requiresManagerApprovalAbove), JSON.stringify(data.allowedCategories || []),
          data.isActive !== false ? 1 : 0, data.approvedBy, data.approvedAt, Date.now(), Date.now()
        );
      }
      
      return this.getEmployeeDiscountByUser(data.userId);
    } catch (error) {
      logger.error('Error upserting employee discount:', error);
      throw new DatabaseError('Failed to create/update employee discount');
    }
  }

  async deleteEmployeeDiscount(userId: string): Promise<boolean> {
    try {
      const result = this.db.prepare('DELETE FROM employee_discounts WHERE user_id = ?').run(userId);
      return result.changes > 0;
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
      discountPercentage: row.discount_percentage,
      maxDiscountAmount: centsToDollarsOrNull(row.max_discount_amount_cents),
      currentMonthUsage: centsToDollars(row.current_month_usage_cents || 0),
      lastResetAt: row.last_reset_at,
      requiresManagerApprovalAbove: centsToDollarsOrNull(row.requires_manager_approval_above_cents),
      allowedCategories: row.allowed_categories ? JSON.parse(row.allowed_categories) : [],
      isActive: Boolean(row.is_active),
      approvedBy: row.approved_by,
      approvedByName: row.approved_by_name,
      approvedAt: row.approved_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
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

      if (filters?.orderId) {
        query += ' AND du.order_id = ?';
        params.push(filters.orderId);
      }
      if (filters?.customerId) {
        query += ' AND du.customer_id = ?';
        params.push(filters.customerId);
      }
      if (filters?.startDate) {
        query += ' AND du.applied_at >= ?';
        params.push(filters.startDate);
      }
      if (filters?.endDate) {
        query += ' AND du.applied_at <= ?';
        params.push(filters.endDate);
      }

      query += ' ORDER BY du.applied_at DESC LIMIT 500';

      const rows = this.db.prepare(query).all(...params) as any[];
      return rows.map(r => ({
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
        requiresApproval: Boolean(r.requires_approval),
        approvedBy: r.approved_by,
        approvedByName: r.approved_by_name,
        approvalStatus: r.approval_status,
        appliedBy: r.applied_by,
        appliedByName: r.applied_by_name,
        appliedAt: r.applied_at,
      }));
    } catch (error) {
      logger.error('Error getting discount usage:', error);
      throw new DatabaseError('Failed to get discount usage');
    }
  }

  async logDiscountUsage(data: any): Promise<any> {
    try {
      const id = crypto.randomUUID();
      this.db.prepare(
        `INSERT INTO discount_usage (
          id, order_id, quote_id, discount_source,
          discount_type_id, promo_code_id, employee_discount_id,
          discount_code, discount_name, discount_type, discount_value_scaled, discount_amount_cents,
          manual_reason, customer_id, customer_email,
          requires_approval, approved_by, approval_status, applied_by, applied_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id, data.orderId, data.quoteId, data.discountSource,
        data.discountTypeId, data.promoCodeId, data.employeeDiscountId,
        data.discountCode, data.discountName, data.discountType, toCentsOrNull(data.discountValue), toCents(Number(data.discountAmount)),
        data.manualReason, data.customerId, data.customerEmail,
        data.requiresApproval ? 1 : 0, data.approvedBy, data.approvalStatus || 'none', data.appliedBy, Date.now()
      );
      const { discount_value_scaled, discount_amount_cents, ...rest } = this.db
        .prepare('SELECT * FROM discount_usage WHERE id = ?')
        .get(id) as DbRow;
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
        whereClause += ' AND applied_at >= ?';
        params.push(filters.startDate);
      }
      if (filters?.endDate) {
        whereClause += ' AND applied_at <= ?';
        params.push(filters.endDate);
      }

      const result = this.db.prepare(
        `SELECT
          COUNT(*) as total_discounts,
          COALESCE(SUM(discount_amount_cents), 0) as total_discount_amount,
          SUM(CASE WHEN discount_source = 'promo_code' THEN 1 ELSE 0 END) as promo_code_count,
          COALESCE(SUM(CASE WHEN discount_source = 'promo_code' THEN discount_amount_cents ELSE 0 END), 0) as promo_code_amount,
          SUM(CASE WHEN discount_source = 'quick_discount' THEN 1 ELSE 0 END) as quick_discount_count,
          COALESCE(SUM(CASE WHEN discount_source = 'quick_discount' THEN discount_amount_cents ELSE 0 END), 0) as quick_discount_amount,
          SUM(CASE WHEN discount_source = 'employee' THEN 1 ELSE 0 END) as employee_discount_count,
          COALESCE(SUM(CASE WHEN discount_source = 'employee' THEN discount_amount_cents ELSE 0 END), 0) as employee_discount_amount,
          SUM(CASE WHEN discount_source = 'manual' THEN 1 ELSE 0 END) as manual_discount_count,
          COALESCE(SUM(CASE WHEN discount_source = 'manual' THEN discount_amount_cents ELSE 0 END), 0) as manual_discount_amount
        FROM discount_usage
        WHERE 1=1 ${whereClause}`
      ).get(...params) as any;

      return {
        totalDiscounts: result.total_discounts || 0,
        totalDiscountAmount: centsToDollars(result.total_discount_amount || 0),
        promoCodeCount: result.promo_code_count || 0,
        promoCodeAmount: centsToDollars(result.promo_code_amount || 0),
        quickDiscountCount: result.quick_discount_count || 0,
        quickDiscountAmount: centsToDollars(result.quick_discount_amount || 0),
        employeeDiscountCount: result.employee_discount_count || 0,
        employeeDiscountAmount: centsToDollars(result.employee_discount_amount || 0),
        manualDiscountCount: result.manual_discount_count || 0,
        manualDiscountAmount: centsToDollars(result.manual_discount_amount || 0),
      };
    } catch (error) {
      logger.error('Error getting discount stats:', error);
      throw new DatabaseError('Failed to get discount stats');
    }
  }

  // ===== Reporting Aggregations =====
  //
  // The Postgres counterparts of these, with the two dialect differences that
  // matter spelled out:
  //
  //  - `orders.created_at` is an INTEGER of epoch milliseconds here and a
  //    TIMESTAMP there, so the range predicate compares the parameter directly
  //    instead of going through `to_timestamp`.
  //  - Day bucketing is done in Node by `bucketOrdersByLocalDay`, in the store's
  //    time zone (settings.timezone, UTC when unset), the way hourly bucketing is,
  //    so both adapters agree; the SQL only fetches the rows.
  //
  // `FILTER (WHERE ...)` is avoided in favour of `SUM(CASE ...)`, as elsewhere
  // in this adapter.
  //
  // **Every money aggregate is `ROUND(..., 2)`, and that is not cosmetic.**
  // Money is `DECIMAL(10, 2)` in Postgres, where a SUM is exact, but `REAL` here
  // — IEEE floating point. Summing $15.12 and $5.00 in REAL yields
  // 20.119999999999997, which reaches a report card as "$20.119999999999997"
  // and, worse, fails to reconcile against the same figures from Postgres. The
  // column type is the constraint; re-rounding each sum to the cent is what
  // restores the DECIMAL semantics the rest of the system assumes. Found by
  // executing these queries in CI, which is the entire reason this spec exists.
  //
  // `RegisterFilter` narrows every one of these, threaded through as an
  // additional, optional predicate. `locationIds` is always expressed as a
  // subquery against `registers` rather than an extra JOIN, so it applies
  // uniformly whether or not the query already joins that table.

  /**
   * Builds ` AND ...` fragments for a {@link RegisterFilter}, `?`-parameterised
   * to match this file's placeholder style.
   *
   * `registerCol`/`cashierCol` are the columns on the query's own rows —
   * `o.register_id`, `r.id`, `s.register_id`, whatever the caller already
   * joined to. An empty array in the filter is treated as "not filtering on
   * this field", same as `undefined`: a caller clearing a multi-select and
   * sending `?registerIds=` should see the unfiltered report, not zero rows.
   */
  private registerFilterSQL(
    filter: RegisterFilter | undefined,
    registerCol: string,
    cashierCol?: string,
    orderIdCol?: string
  ): { clause: string; params: unknown[] } {
    const parts: string[] = [];
    const params: unknown[] = [];

    if (filter?.registerIds?.length) {
      parts.push(`${registerCol} IN (${filter.registerIds.map(() => '?').join(',')})`);
      params.push(...filter.registerIds);
    }
    if (filter?.locationIds?.length) {
      parts.push(
        `${registerCol} IN (SELECT id FROM registers WHERE location_id IN (${filter.locationIds
          .map(() => '?')
          .join(',')}))`
      );
      params.push(...filter.locationIds);
    }
    if (cashierCol && filter?.cashierUserIds?.length) {
      parts.push(`${cashierCol} IN (${filter.cashierUserIds.map(() => '?').join(',')})`);
      params.push(...filter.cashierUserIds);
    }
    // A refund follows the campaign of the sale it came from.
    if (orderIdCol && filter?.campaignId) {
      parts.push(`${orderIdCol} IN (SELECT id FROM orders WHERE campaign_id = ?)`);
      params.push(filter.campaignId);
    }

    return { clause: parts.length ? ` AND ${parts.join(' AND ')}` : '', params };
  }

  async getSalesTotals(range: ReportRange, filter?: RegisterFilter): Promise<SalesTotals> {
    try {
      const { clause, params: filterParams } = this.registerFilterSQL(
        filter,
        'register_id',
        'cashier_user_id',
        'id'
      );
      const row = this.db
        .prepare(
          `SELECT
             COUNT(*) as order_count,
             COALESCE(SUM(subtotal_cents - gift_card_sold_cents - donation_cents), 0) as gross,
             COALESCE(SUM(discount_total_cents), 0) as discounts,
             COALESCE(SUM(tax_total_cents), 0) as tax,
             COALESCE(SUM(total_cents - tip_cents - gift_card_sold_cents - donation_cents), 0) as net,
             COALESCE(SUM(tip_cents), 0) as tips,
             COALESCE(SUM(donation_cents), 0) as donations
           FROM orders
           WHERE created_at >= ? AND created_at <= ?${zoneRangeSql(range, 'created_at', 'register_id', sqliteTs)}${clause}`
        )
        .get(...paddedBounds(range), ...filterParams) as DbRow;

      return {
        orderCount: Number(row.order_count ?? 0),
        gross: centsToDollars(row.gross ?? 0),
        discounts: centsToDollars(row.discounts ?? 0),
        tax: centsToDollars(row.tax ?? 0),
        net: centsToDollars(row.net ?? 0),
        tips: centsToDollars(row.tips ?? 0),
        donations: centsToDollars(row.donations ?? 0),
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
        'cashier_user_id'
      );
      const rows = this.db
        .prepare(
          `SELECT
             created_at as created_at,
             (SELECT l.timezone FROM registers r JOIN locations l ON l.id = r.location_id WHERE r.id = orders.register_id) as tz,
             subtotal_cents - gift_card_sold_cents - donation_cents as gross,
             total_cents - tip_cents - gift_card_sold_cents - donation_cents as net
           FROM orders
           WHERE created_at >= ? AND created_at <= ?${zoneRangeSql(range, 'created_at', 'register_id', sqliteTs)}${clause}`
        )
        .all(...paddedBounds(range), ...filterParams) as DbRow[];
      const timezone = ((await this.getSettings()) as { timezone?: string } | null)?.timezone;

      return bucketOrdersByLocalDay(
        rows.map((row) => ({
          createdAt: Number(row.created_at),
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
        'o.cashier_user_id'
      );
      const rows = this.db
        .prepare(
          `SELECT
             t.name AS name,
             t.rate_bps AS rate_bps,
             COUNT(DISTINCT t.order_id) AS order_count,
             COALESCE(SUM(t.taxable_cents), 0) AS taxable,
             COALESCE(SUM(t.tax_cents), 0) AS tax
           FROM order_tax_lines t
           JOIN orders o ON o.id = t.order_id
           WHERE o.created_at >= ? AND o.created_at <= ?${zoneRangeSql(range, 'o.created_at', 'o.register_id', sqliteTs)}${clause}
           GROUP BY t.name, t.rate_bps
           ORDER BY t.name, t.rate_bps`
        )
        .all(...paddedBounds(range), ...filterParams) as DbRow[];

      return rows.map((row) => ({
        name: String(row.name),
        rateBps: Number(row.rate_bps),
        orderCount: Number(row.order_count ?? 0),
        taxableAmount: centsToDollars(row.taxable ?? 0),
        taxAmount: centsToDollars(row.tax ?? 0),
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
      const { clause, params: filterParams } = this.registerFilterSQL(
        filter,
        'o.register_id',
        'o.cashier_user_id'
      );
      const rows = this.db
        .prepare(
          `SELECT
             oi.product_id as product_id,
             MIN(oi.name_snapshot) as name,
             COALESCE(SUM(oi.quantity), 0) as quantity,
             COALESCE(SUM(oi.line_total_cents), 0) as revenue
           FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
           WHERE o.created_at >= ? AND o.created_at <= ?${zoneRangeSql(range, 'o.created_at', 'o.register_id', sqliteTs)} AND oi.product_id NOT IN ('${GIFT_CARD_LINE_ID}', '${DONATION_LINE_ID}')${clause}
           GROUP BY oi.product_id
           ORDER BY revenue DESC, quantity DESC
           LIMIT ?`
        )
        .all(...paddedBounds(range), ...filterParams, limit) as DbRow[];

      return rows.map((row) => ({
        productId: String(row.product_id),
        name: String(row.name),
        quantity: Number(row.quantity ?? 0),
        revenue: centsToDollars(row.revenue ?? 0),
      }));
    } catch (error) {
      logger.error('Error getting top products:', error);
      throw new DatabaseError('Failed to get top products');
    }
  }

  async getMarginRows(range: ReportRange): Promise<MarginRow[]> {
    try {
      const rows = this.db
        .prepare(
          `SELECT oi.product_id AS product_id, MIN(oi.name_snapshot) AS name,
             COALESCE(SUM(oi.quantity), 0) AS quantity,
             COALESCE(SUM(oi.line_total_cents), 0) AS revenue_cents,
             COALESCE(SUM(CASE WHEN pv.unit_cost_cents IS NOT NULL THEN oi.quantity ELSE 0 END), 0) AS costed_quantity,
             COALESCE(SUM(CASE WHEN pv.unit_cost_cents IS NOT NULL THEN oi.line_total_cents ELSE 0 END), 0) AS costed_revenue_cents,
             COALESCE(SUM(CASE WHEN pv.unit_cost_cents IS NOT NULL THEN oi.quantity * pv.unit_cost_cents ELSE 0 END), 0) AS cost_cents
           FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
           LEFT JOIN product_variants pv ON pv.id = oi.variant_id
           WHERE o.created_at >= ? AND o.created_at <= ?${zoneRangeSql(range, 'o.created_at', 'o.register_id', sqliteTs)} AND oi.product_id NOT IN ('${GIFT_CARD_LINE_ID}', '${DONATION_LINE_ID}')
           GROUP BY oi.product_id
           ORDER BY revenue_cents DESC`
        )
        .all(...paddedBounds(range)) as DbRow[];
      return rows.map(marginRowFromRow);
    } catch (error) {
      logger.error('Error getting margin rows:', error);
      throw new DatabaseError('Failed to get margin');
    }
  }

  async getPaymentMix(range: ReportRange, filter?: RegisterFilter): Promise<PaymentMix[]> {
    try {
      // The range (and filter) parameters appear twice because the UNION
      // reads `orders` twice; `?` is positional, so the values are passed
      // twice to match. Filtered on `o.*` in both branches — `payments` rows
      // are attributed through the order they belong to, not their own
      // (also backfilled, but redundant) `register_id`.
      const { clause, params: filterParams } = this.registerFilterSQL(
        filter,
        'o.register_id',
        'o.cashier_user_id'
      );
      const rows = this.db
        .prepare(
          `SELECT MAX(method) as method, COUNT(*) as count, COALESCE(SUM(amount), 0) as amount
           FROM (
             SELECT ${TENDER_GROUP_SQL.key} as gkey, ${TENDER_GROUP_SQL.label} as method, p.amount_cents as amount
             FROM payments p
             JOIN orders o ON o.id = p.order_id
             WHERE o.created_at >= ? AND o.created_at <= ?${zoneRangeSql(range, 'o.created_at', 'o.register_id', sqliteTs)}${clause}
             UNION ALL
             SELECT ${ORDER_GROUP_SQL.key} as gkey, ${ORDER_GROUP_SQL.label} as method, o.total_cents as amount
             FROM orders o
             WHERE o.created_at >= ? AND o.created_at <= ?${zoneRangeSql(range, 'o.created_at', 'o.register_id', sqliteTs)}${clause}
               AND NOT EXISTS (SELECT 1 FROM payments p2 WHERE p2.order_id = o.id)
           )
           GROUP BY gkey
           ORDER BY amount DESC, method`
        )
        .all(
          ...paddedBounds(range),
          ...filterParams,
          ...paddedBounds(range),
          ...filterParams
        ) as DbRow[];

      return rows.map((row) => ({
        method: String(row.method),
        count: Number(row.count ?? 0),
        amount: centsToDollars(row.amount ?? 0),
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
        'original_order_id'
      );
      const row = this.db
        .prepare(
          `SELECT
             SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as return_count,
             COALESCE(SUM(CASE WHEN status = 'completed' THEN total_cents ELSE 0 END), 0) as refunded_cents,
             SUM(CASE WHEN status IN ('pending', 'approved') THEN 1 ELSE 0 END) as pending_count,
             COALESCE(SUM(CASE WHEN status IN ('pending', 'approved') THEN total_cents ELSE 0 END), 0) as pending_amount_cents,
             COALESCE(SUM(CASE WHEN status = 'completed' THEN (SELECT COALESCE(SUM(ri.line_total_cents), 0) FROM return_items ri WHERE ri.return_id = returns.id AND ri.product_id = '${DONATION_LINE_ID}') ELSE 0 END), 0) as donation_refunded_cents
           FROM returns
           WHERE created_at >= ? AND created_at <= ?${zoneRangeSql(range, 'created_at', 'register_id', sqliteTs)}${clause}`
        )
        .get(...paddedBounds(range), ...filterParams) as DbRow;

      return {
        returnCount: Number(row.return_count ?? 0),
        refunded: centsToDollars(row.refunded_cents ?? 0),
        pendingCount: Number(row.pending_count ?? 0),
        pendingAmount: centsToDollars(row.pending_amount_cents ?? 0),
        donationRefunded: centsToDollars(row.donation_refunded_cents ?? 0),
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
        'cashier_user_id'
      );
      const rows = this.db
        .prepare(
          `SELECT
             COALESCE(NULLIF(reason_code, ''), 'unspecified') as reason_code,
             COUNT(*) as return_count,
             COALESCE(SUM(total_cents), 0) as refunded_cents
           FROM returns
           WHERE status = 'completed'
             AND created_at >= ? AND created_at <= ?${zoneRangeSql(range, 'created_at', 'register_id', sqliteTs)}${clause}
           GROUP BY 1
           ORDER BY refunded_cents DESC, reason_code`
        )
        .all(...paddedBounds(range), ...filterParams) as DbRow[];

      return rows.map((row) => ({
        reasonCode: String(row.reason_code),
        returnCount: Number(row.return_count ?? 0),
        refunded: centsToDollars(row.refunded_cents ?? 0),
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
   * `JOIN orders o ON o.register_id = r.id AND o.created_at BETWEEN ? AND ?`
   * puts the range predicate in the join condition rather than the WHERE
   * clause. With an INNER JOIN the two are equivalent, but writing it this way
   * makes it obvious this is *not* a LEFT JOIN: a register that sold nothing
   * in range does not appear, and nothing here filters on `r.status`, so a
   * retired or disabled register that DID trade in range appears exactly like
   * an active one.
   */
  async getSalesByRegister(
    range: ReportRange,
    filter?: RegisterFilter
  ): Promise<SalesByRegister[]> {
    try {
      const { clause: registerClause, params: registerParams } = this.registerFilterSQL(
        filter,
        'r.id'
      );
      const { clause: orderClause, params: orderParams } = this.registerFilterSQL(
        filter,
        'o.register_id',
        'o.cashier_user_id'
      );
      const rows = this.db
        .prepare(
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
             AND o.created_at >= ? AND o.created_at <= ?${zoneRangeSql(range, 'o.created_at', 'o.register_id', sqliteTs)}${orderClause}
           WHERE 1=1${registerClause}
           GROUP BY r.id, r.display_code, r.name, r.location_id, l.name, r.type, r.has_cash_drawer, r.status
           ORDER BY l.name ASC, r.register_number ASC`
        )
        .all(...paddedBounds(range), ...orderParams, ...registerParams) as DbRow[];

      return rows.map((row) => ({
        registerId: String(row.register_id),
        displayCode: String(row.display_code),
        name: String(row.name),
        locationId: String(row.location_id),
        locationName: String(row.location_name),
        type: String(row.type),
        hasCashDrawer: Boolean(row.has_cash_drawer),
        status: String(row.status),
        orderCount: Number(row.order_count ?? 0),
        gross: centsToDollars(row.gross ?? 0),
        discounts: centsToDollars(row.discounts ?? 0),
        tax: centsToDollars(row.tax ?? 0),
        net: centsToDollars(row.net ?? 0),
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
   */
  async getSalesByCashier(range: ReportRange, filter?: RegisterFilter): Promise<SalesByCashier[]> {
    try {
      const { clause, params: filterParams } = this.registerFilterSQL(
        filter,
        'o.register_id',
        'o.cashier_user_id'
      );
      const rows = this.db
        .prepare(
          `SELECT
             COALESCE(o.cashier_user_id, 'unknown') as cashier_user_id,
             COALESCE(u.name, 'Unknown') as cashier_name,
             COUNT(*) as order_count,
             COALESCE(SUM(o.subtotal_cents - o.gift_card_sold_cents - o.donation_cents), 0) as gross,
             COALESCE(SUM(o.total_cents - o.tip_cents - o.gift_card_sold_cents - o.donation_cents), 0) as net
           FROM orders o
           LEFT JOIN users u ON u.id = o.cashier_user_id
           WHERE o.created_at >= ? AND o.created_at <= ?${zoneRangeSql(range, 'o.created_at', 'o.register_id', sqliteTs)}${clause}
           GROUP BY COALESCE(o.cashier_user_id, 'unknown'), COALESCE(u.name, 'Unknown')
           ORDER BY net DESC`
        )
        .all(...paddedBounds(range), ...filterParams) as DbRow[];

      return rows.map((row) => ({
        cashierUserId: String(row.cashier_user_id),
        cashierName: String(row.cashier_name),
        orderCount: Number(row.order_count ?? 0),
        gross: centsToDollars(row.gross ?? 0),
        net: centsToDollars(row.net ?? 0),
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
   * WHERE location_id IN (...))`), since `registerFilterSQL`'s `locationIds`
   * branch is always expressed as a subquery against `registers` regardless
   * of which register-identifying column it is applied to. Applying it again
   * against `l.id` directly would compare a location id to a set of register
   * ids — never equal, so it would silently zero out every result whenever
   * `registerIds` was the only filter in play. Found by the integration test
   * below.
   */
  async getSalesByLocation(range: ReportRange, filter?: RegisterFilter): Promise<SalesByLocation[]> {
    try {
      const { clause: registerClause, params: registerParams } = this.registerFilterSQL(
        filter,
        'r.id'
      );
      const { clause: orderClause, params: orderParams } = this.registerFilterSQL(
        filter,
        'o.register_id',
        'o.cashier_user_id'
      );
      const rows = this.db
        .prepare(
          `SELECT
             l.id as location_id,
             l.name as location_name,
             COUNT(DISTINCT o.register_id) as register_count,
             COUNT(o.id) as order_count,
             COALESCE(SUM(o.total_cents - o.tip_cents - o.gift_card_sold_cents - o.donation_cents), 0) as net
           FROM locations l
           JOIN registers r ON r.location_id = l.id
           JOIN orders o ON o.register_id = r.id
             AND o.created_at >= ? AND o.created_at <= ?${zoneRangeSql(range, 'o.created_at', 'o.register_id', sqliteTs)}${orderClause}
           WHERE 1=1${registerClause}
           GROUP BY l.id, l.name
           ORDER BY l.name ASC`
        )
        .all(...paddedBounds(range), ...orderParams, ...registerParams) as DbRow[];

      return rows.map((row) => ({
        locationId: String(row.location_id),
        locationName: String(row.location_name),
        registerCount: Number(row.register_count ?? 0),
        orderCount: Number(row.order_count ?? 0),
        net: centsToDollars(row.net ?? 0),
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
      const { clause, params: filterParams } = this.registerFilterSQL(filter, 'r.id');
      const rows = this.db
        .prepare(
          `SELECT
             r.id as register_id,
             r.display_code as display_code,
             r.name as name,
             COUNT(s.id) as session_count,
             COALESCE(SUM(s.variance_cents), 0) as total_variance_cents,
             COALESCE(MIN(s.variance_cents), 0) as worst_variance_cents,
             SUM(CASE WHEN s.variance_cents < 0 THEN 1 ELSE 0 END) as short_count
           FROM registers r
           JOIN cash_drawer_sessions s ON s.register_id = r.id
             AND s.status = 'closed' AND s.closed_at >= ? AND s.closed_at <= ?${zoneRangeSql(range, 's.closed_at', 's.register_id', sqliteTs)}
           WHERE 1=1${clause}
           GROUP BY r.id, r.display_code, r.name
           ORDER BY total_variance_cents ASC`
        )
        .all(...paddedBounds(range), ...filterParams) as DbRow[];

      return rows.map((row) => ({
        registerId: String(row.register_id),
        displayCode: String(row.display_code),
        name: String(row.name),
        sessionCount: Number(row.session_count ?? 0),
        totalVariance: centsToDollars(row.total_variance_cents ?? 0),
        worstVariance: centsToDollars(row.worst_variance_cents ?? 0),
        shortCount: Number(row.short_count ?? 0),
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
      const { clause: registerClause, params: registerParams } = this.registerFilterSQL(
        filter,
        'r.id'
      );
      const { clause: overrideClause, params: overrideParams } = this.registerFilterSQL(
        filter,
        'o.register_id',
        'o.requested_by_user_id'
      );
      const rows = this.db
        .prepare(
          `SELECT
             r.id as register_id,
             r.display_code as display_code,
             r.name as name,
             COUNT(o.id) as no_sale_count
           FROM registers r
           JOIN register_overrides o ON o.register_id = r.id
             AND o.action = 'no_sale' AND o.created_at >= ? AND o.created_at <= ?${zoneRangeSql(range, 'o.created_at', 'o.register_id', sqliteTs)}${overrideClause}
           WHERE 1=1${registerClause}
           GROUP BY r.id, r.display_code, r.name
           ORDER BY no_sale_count DESC`
        )
        .all(...paddedBounds(range), ...overrideParams, ...registerParams) as DbRow[];

      return rows.map((row) => ({
        registerId: String(row.register_id),
        displayCode: String(row.display_code),
        name: String(row.name),
        noSaleCount: Number(row.no_sale_count ?? 0),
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
   */
  async getRegisterHourly(range: ReportRange, registerId: string): Promise<RegisterHourly[]> {
    try {
      const location = this.db
        .prepare(
          `SELECT l.timezone as timezone
           FROM registers r
           JOIN locations l ON l.id = r.location_id
           WHERE r.id = ?`
        )
        .get(registerId) as DbRow | undefined;

      // NULL location zone inherits the store zone; the range's days are counted in that zone.
      const storeZone = ((await this.getSettings()) as { timezone?: string } | null)?.timezone;
      const timezone = effectiveZone(location?.timezone as string | null | undefined, storeZone);
      const bounds = boundsForZone(range, timezone);

      const orders = this.db
        .prepare(
          `SELECT created_at as created_at, total_cents
           FROM orders
           WHERE register_id = ? AND created_at >= ? AND created_at <= ?`
        )
        .all(registerId, bounds.from, bounds.to) as DbRow[];

      return bucketOrdersByLocalHour(
        orders.map((row) => ({ createdAt: Number(row.created_at), total: centsToDollars(row.total_cents) })),
        timezone
      );
    } catch (error) {
      logger.error('Error getting register hourly report:', error);
      throw new DatabaseError('Failed to get register hourly report');
    }
  }

  // ===== Terminal Transaction Operations =====
  /** Counterpart to the Postgres implementation; see that file for the reasoning. */
  async createPaymentAttempt(data: PaymentAttemptCreate): Promise<PaymentAttempt> {
    try {
      const id = crypto.randomUUID();
      const now = Date.now();
      this.db.prepare(
        `INSERT INTO payment_attempts
           (id, created_at, updated_at, org_id, register_id, cashier_user_id, shift_id,
            amount_cents, currency, provider, cart_snapshot, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
      ).run(
        id,
        now,
        now,
        data.orgId ?? null,
        data.registerId ?? null,
        data.cashierUserId ?? null,
        data.shiftId ?? null,
        data.amountCents,
        data.currency,
        data.provider,
        data.cartSnapshot === undefined ? null : JSON.stringify(data.cartSnapshot)
      );
      return mapPaymentAttempt(
        this.db.prepare('SELECT * FROM payment_attempts WHERE id = ?').get(id) as DbRow
      );
    } catch (error) {
      logger.error('Error creating payment attempt:', error);
      throw new DatabaseError('Failed to record the payment attempt');
    }
  }

  async getPaymentAttemptById(id: string): Promise<PaymentAttempt | null> {
    try {
      const row = this.db.prepare('SELECT * FROM payment_attempts WHERE id = ?').get(id) as DbRow | undefined;
      return row ? mapPaymentAttempt(row) : null;
    } catch (error) {
      logger.error('Error loading payment attempt:', error);
      throw new DatabaseError('Failed to load the payment attempt');
    }
  }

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
      const assignments = present.map(([column]) => `${column} = ?`);
      this.db.prepare(
        `UPDATE payment_attempts
            SET ${assignments.join(', ')}, updated_at = ?
          WHERE id = ?`
      ).run(...present.map(([, value]) => value), Date.now(), id);
      return this.getPaymentAttemptById(id);
    } catch (error) {
      logger.error('Error updating payment attempt:', error);
      throw new DatabaseError('Failed to update the payment attempt');
    }
  }

  /** Counterpart to the Postgres implementation; see that file for the reasoning. */
  async claimWebhookEvent(event: {
    id: string;
    type: string;
    chargeId?: string;
  }): Promise<boolean> {
    try {
      const result = this.db.prepare(
        `INSERT OR IGNORE INTO webhook_events (id, type, received_at, charge_id)
         VALUES (?, ?, ?, ?)`
      ).run(event.id, event.type, Date.now(), event.chargeId ?? null);
      return result.changes > 0;
    } catch (error) {
      logger.error('Error claiming webhook event:', error);
      throw new DatabaseError('Failed to record the webhook event');
    }
  }

  async markWebhookEventHandled(id: string, handlerError?: string): Promise<void> {
    try {
      this.db.prepare(
        'UPDATE webhook_events SET handled_at = ?, handler_error = ? WHERE id = ?'
      ).run(Date.now(), handlerError ?? null, id);
    } catch (error) {
      logger.error('Error marking webhook event handled:', error);
    }
  }

  /** The oldest unsettled card attempt for a pickup order, or null; what stops a second charge. */
  async findOpenPickupAttempt(orderId: string): Promise<PaymentAttempt | null> {
    try {
      const row = this.db.prepare(
        `SELECT * FROM payment_attempts
         WHERE json_extract(cart_snapshot, '$.pickupOrderId') = ? AND order_id IS NULL AND status IN ('pending', 'authorized')
         ORDER BY created_at ASC, id ASC LIMIT 1`
      ).get(orderId) as DbRow | undefined;
      return row ? mapPaymentAttempt(row) : null;
    } catch (error) {
      logger.error('Error finding open pickup attempt:', error);
      throw new DatabaseError('Failed to load the payment attempt');
    }
  }

  async getPaymentAttemptByChargeId(chargeId: string): Promise<PaymentAttempt | null> {
    try {
      const row = this.db.prepare(
        'SELECT * FROM payment_attempts WHERE charge_id = ? ORDER BY created_at DESC LIMIT 1'
      ).get(chargeId) as DbRow | undefined;
      return row ? mapPaymentAttempt(row) : null;
    } catch (error) {
      logger.error('Error loading payment attempt by charge:', error);
      throw new DatabaseError('Failed to load the payment attempt');
    }
  }

  async markRefundFailed(processorRefundId: string, failureReason: string | null): Promise<void> {
    try {
      this.db.prepare(
        `UPDATE refund_transactions
            SET status = 'failed', failure_reason = ?, completed_at = NULL
          WHERE processor_transaction_id = ?`
      ).run(failureReason, processorRefundId);
    } catch (error) {
      logger.error('Error marking refund failed:', error);
    }
  }

  /** Counterpart to the Postgres implementation; see that file for the reasoning. */
  async listUnreconciledAttempts(options: {
    olderThanMs?: number;
    limit?: number;
  } = {}): Promise<PaymentAttempt[]> {
    try {
      const cutoff = Date.now() - (options.olderThanMs ?? 0);
      const rows = this.db.prepare(
        `SELECT * FROM payment_attempts
          WHERE order_id IS NULL
            AND status IN ('authorized', 'pending')
            AND created_at <= ?
          ORDER BY created_at ASC
          LIMIT ?`
      ).all(cutoff, options.limit ?? 200) as DbRow[];
      return rows.map(mapPaymentAttempt);
    } catch (error) {
      logger.error('Error listing unreconciled attempts:', error);
      throw new DatabaseError('Failed to load unreconciled payments');
    }
  }

  async createTerminalTransaction(data: TerminalTransactionCreate): Promise<{ id: string }> {
    try {
      const id = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO terminal_transactions
             (id, created_at, amount, currency, provider, charge_id, status, reader_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          data.startedAt,
          data.amount,
          data.currency,
          data.provider,
          data.chargeId,
          data.status,
          data.readerId ?? null
        );
      return { id };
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

      if (updates.status !== undefined) { fields.push('status = ?'); values.push(updates.status); }
      if (updates.authCode !== undefined) { fields.push('auth_code = ?'); values.push(updates.authCode); }
      if (updates.errorMessage !== undefined) { fields.push('error_message = ?'); values.push(updates.errorMessage); }
      if (updates.orderId !== undefined) { fields.push('order_id = ?'); values.push(updates.orderId); }
      if (updates.durationMs !== undefined) { fields.push('duration_ms = ?'); values.push(updates.durationMs); }

      if (fields.length === 0) return;

      values.push(chargeId);
      this.db.prepare(`UPDATE terminal_transactions SET ${fields.join(', ')} WHERE charge_id = ?`).run(...values);
    } catch (error) {
      logger.error('Error updating terminal transaction:', error);
      throw new DatabaseError('Failed to update terminal transaction');
    }
  }

  // ===== Cash drawer sessions =====

  /** Scoped to one register: three tills can each have a session open at once. */
  async getOpenDrawerSession(registerId: string): Promise<DbRow | null> {
    try {
      const row = this.db
        .prepare(
          `SELECT s.*, o.name AS opened_by_name,
                  r.name AS register_name, r.display_code AS register_display_code
           FROM cash_drawer_sessions s
           LEFT JOIN users o ON s.opened_by = o.id
           LEFT JOIN registers r ON s.register_id = r.id
           WHERE s.status = 'open' AND s.register_id = ? LIMIT 1`
        )
        .get(registerId) as DbRow | undefined;
      return row ? mapDrawerSessionRow(row) : null;
    } catch (error) {
      logger.error('Error getting open drawer session:', error);
      throw new DatabaseError('Failed to get drawer session');
    }
  }

  /**
   * See the Postgres adapter: the per-register partial unique index is what
   * enforces exclusivity. `registerId` is required at the type level (an
   * object parameter, not a positional string) so a caller cannot omit it
   * and land a NULL that the unique index would not constrain at all - NULLs
   * are distinct from one another in both SQLite's and Postgres's unique
   * indexes.
   */
  async openDrawerSession(input: {
    registerId: string;
    openingFloat: number;
    userId?: string;
  }): Promise<DbRow> {
    try {
      const id = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO cash_drawer_sessions (id, register_id, opened_by, opened_at, opening_float_cents, status)
           VALUES (?, ?, ?, ?, ?, 'open')`
        )
        .run(id, input.registerId, input.userId ?? null, Date.now(), toCents(input.openingFloat));

      return mapDrawerSessionRow(
        this.db.prepare('SELECT * FROM cash_drawer_sessions WHERE id = ?').get(id) as DbRow
      );
    } catch (error) {
      if (String((error as Error).message).includes('UNIQUE')) {
        throw new ValidationError(`Register ${input.registerId} already has a drawer session open`);
      }
      logger.error('Error opening drawer session:', error);
      throw new DatabaseError('Failed to open drawer session');
    }
  }

  /**
   * Float, plus cash taken in, less change given out, for this session.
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
      const row = this.db
        .prepare(
          `SELECT
             s.opening_float_cents
               + COALESCE((SELECT SUM(COALESCE(o.amount_tendered_cents, o.total_cents) - COALESCE(o.change_given_cents, 0))
                           FROM orders o
                           WHERE o.drawer_session_id = s.id AND LOWER(o.payment_method) = 'cash'), 0)
               + COALESCE((SELECT SUM(p.amount_cents) FROM invoice_payments p
                           WHERE p.drawer_session_id = s.id AND p.method = 'cash'), 0)
               AS expected_cents
           FROM cash_drawer_sessions s
           WHERE s.id = ?`
        )
        .get(sessionId) as DbRow | undefined;
      return row ? centsToDollars(row.expected_cents) : 0;
    } catch (error) {
      logger.error('Error computing expected drawer cash:', error);
      throw new DatabaseError('Failed to compute expected cash');
    }
  }

  /** Donations taken on this session's sales, in dollars: shown as their own total; they stay inside expected cash like any sale. */
  async getDrawerDonations(sessionId: string): Promise<number> {
    try {
      const row = this.db
        .prepare('SELECT COALESCE(SUM(donation_cents), 0) AS cents FROM orders WHERE drawer_session_id = ?')
        .get(sessionId) as DbRow;
      return centsToDollars(row.cents);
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
      const countedCents = toCents(countedCash);
      const expectedCents = toCents(expectedCash);
      const result = this.db
        .prepare(
          `UPDATE cash_drawer_sessions
           SET status = 'closed', closed_at = ?, closed_by = ?,
               counted_cash_cents = ?, expected_cash_cents = ?, variance_cents = ? - ?, notes = ?
           WHERE id = ? AND status = 'open'`
        )
        .run(Date.now(), userId ?? null, countedCents, expectedCents, countedCents, expectedCents, notes ?? null, sessionId);

      if (result.changes === 0) return null;
      return mapDrawerSessionRow(
        this.db.prepare('SELECT * FROM cash_drawer_sessions WHERE id = ?').get(sessionId) as DbRow
      );
    } catch (error) {
      logger.error('Error closing drawer session:', error);
      throw new DatabaseError('Failed to close drawer session');
    }
  }

  /** Unfiltered when `registerId` is omitted - the admin reconciliation view. */
  async getDrawerSessions(limit = 50, registerId?: string): Promise<DbRow[]> {
    try {
      let query = `
        SELECT s.*, o.name AS opened_by_name, c.name AS closed_by_name,
               r.name AS register_name, r.display_code AS register_display_code
        FROM cash_drawer_sessions s
        LEFT JOIN users o ON s.opened_by = o.id
        LEFT JOIN users c ON s.closed_by = c.id
        LEFT JOIN registers r ON s.register_id = r.id
      `;
      const params: unknown[] = [];
      if (registerId) {
        query += ' WHERE s.register_id = ?';
        params.push(registerId);
      }
      query += ' ORDER BY s.opened_at DESC LIMIT ?';
      params.push(limit);

      const rows = this.db.prepare(query).all(...params) as DbRow[];
      return rows.map(mapDrawerSessionRow);
    } catch (error) {
      logger.error('Error listing drawer sessions:', error);
      throw new DatabaseError('Failed to list drawer sessions');
    }
  }


  // ===== Product variants =====

  /** See the Postgres adapter: upsert each option's type (per product) and the variant's value. */
  private writeVariantOptions(productId: string, variantId: string, options: VariantOptionInput[]): void {
    for (const option of options) {
      const type = this.db
        .prepare(
          `INSERT INTO variant_option_types (product_id, name, sort_order)
           VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM variant_option_types WHERE product_id = ?))
           ON CONFLICT (product_id, name) DO UPDATE SET name = excluded.name
           RETURNING id`
        )
        .get(productId, option.type, productId) as { id: string };
      this.db
        .prepare(
          `INSERT INTO variant_option_values (variant_id, type_id, value) VALUES (?, ?, ?)
           ON CONFLICT (variant_id, type_id) DO UPDATE SET value = excluded.value`
        )
        .run(variantId, type.id, option.value);
    }
  }

  private readVariantOptions(variantId: string): VariantOptionRow[] {
    return this.db
      .prepare(
        `SELECT t.name AS type, ov.value, t.sort_order AS sortOrder
         FROM variant_option_values ov JOIN variant_option_types t ON t.id = ov.type_id
         WHERE ov.variant_id = ? ORDER BY t.sort_order, t.name`
      )
      .all(variantId) as VariantOptionRow[];
  }

  /** See the Postgres adapter for why these exist. */
  async createVariant(productId: string, variant: Record<string, unknown>): Promise<DbRow | null> {
    try {
      const product = this.db.prepare('SELECT id FROM products WHERE id = ?').get(productId);
      if (!product) return null;

      const id = crypto.randomUUID();
      const normalized = normalizeVariantOptions(variant);
      this.db
        .prepare(
          `INSERT INTO product_variants
           (id, product_id, size, color, price_override_cents, price_delta_cents, sku, barcode, stock, enabled,
            low_stock_threshold)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id, productId, normalized.size, normalized.color,
          toCentsOrNull(variant.priceOverride), toCentsOrNull(variant.priceDelta),
          variant.sku ?? null, variant.barcode ?? null,
          variant.stock ?? 0, variant.enabled !== false ? 1 : 0,
          variant.lowStockThreshold ?? null
        );

      this.writeVariantOptions(productId, id, normalized.options);
      return mapVariantRow(
        this.db.prepare('SELECT * FROM product_variants WHERE id = ?').get(id) as DbRow,
        this.readVariantOptions(id)
      );
    } catch (error) {
      logger.error('Error creating variant:', error);
      throw new DatabaseError('Failed to create variant');
    }
  }

  async updateVariant(
    productId: string,
    variantId: string,
    variant: Record<string, unknown>
  ): Promise<DbRow | null> {
    try {
      const normalized = normalizeVariantOptions(variant);
      const result = this.db
        .prepare(
          `UPDATE product_variants
           SET size = COALESCE(?, size),
               color = COALESCE(?, color),
               price_override_cents = COALESCE(?, price_override_cents),
               price_delta_cents = COALESCE(?, price_delta_cents),
               sku = COALESCE(?, sku),
               barcode = COALESCE(?, barcode),
               stock = COALESCE(?, stock),
               enabled = COALESCE(?, enabled),
               -- See the Postgres adapter: explicit null clears the override.
               low_stock_threshold = CASE
                 WHEN ? = 1 THEN NULL
                 ELSE COALESCE(?, low_stock_threshold)
               END
           WHERE id = ? AND product_id = ?`
        )
        .run(
          normalized.size, normalized.color,
          toCentsOrNull(variant.priceOverride), toCentsOrNull(variant.priceDelta),
          variant.sku ?? null, variant.barcode ?? null,
          variant.stock ?? null,
          variant.enabled === undefined ? null : variant.enabled ? 1 : 0,
          'lowStockThreshold' in variant && variant.lowStockThreshold === null ? 1 : 0,
          variant.lowStockThreshold ?? null,
          variantId, productId
        );

      if (result.changes === 0) return null;
      this.writeVariantOptions(productId, variantId, normalized.options);
      return mapVariantRow(
        this.db.prepare('SELECT * FROM product_variants WHERE id = ?').get(variantId) as DbRow,
        this.readVariantOptions(variantId)
      );
    } catch (error) {
      logger.error('Error updating variant:', error);
      throw new DatabaseError('Failed to update variant');
    }
  }

  // ===== Categories =====
  // See the Postgres adapter for why `products.category` holds the name rather
  // than a foreign key, and what that costs on rename and delete.

  async getAllCategories(): Promise<DbRow[]> {
    try {
      return this.db
        .prepare(
          `SELECT c.id, c.name, c.icon, COUNT(p.id) AS productCount
           FROM categories c
           LEFT JOIN products p ON p.category = c.name
           GROUP BY c.id, c.name, c.icon
           ORDER BY c.name ASC`
        )
        .all() as DbRow[];
    } catch (error) {
      logger.error('Error getting categories:', error);
      throw new DatabaseError('Failed to get categories');
    }
  }

  /** See the Postgres adapter: names products use that no category row defines. */
  async getUnmanagedCategories(): Promise<DbRow[]> {
    try {
      return this.db
        .prepare(
          `SELECT p.category AS name, COUNT(*) AS productCount
           FROM products p
           LEFT JOIN categories c ON c.name = p.category
           WHERE c.id IS NULL AND p.category IS NOT NULL AND p.category <> ''
           GROUP BY p.category
           ORDER BY p.category ASC`
        )
        .all() as DbRow[];
    } catch (error) {
      logger.error('Error getting unmanaged categories:', error);
      throw new DatabaseError('Failed to get categories');
    }
  }

  async createCategory(name: string, icon: string | null): Promise<DbRow | null> {
    try {
      const clash = this.db
        .prepare('SELECT id FROM categories WHERE LOWER(name) = LOWER(?)')
        .get(name);
      if (clash) return null;

      const id = crypto.randomUUID();
      this.db.prepare('INSERT INTO categories (id, name, icon) VALUES (?, ?, ?)').run(id, name, icon);
      return { id, name, icon, productCount: 0 };
    } catch (error) {
      logger.error('Error creating category:', error);
      throw new DatabaseError('Failed to create category');
    }
  }

  async renameCategory(
    id: string,
    name: string,
    icon: string | null | undefined
  ): Promise<DbRow | null | 'duplicate'> {
    try {
      const run = this.db.transaction(() => {
        const existing = this.db.prepare('SELECT name FROM categories WHERE id = ?').get(id) as
          | { name: string }
          | undefined;
        if (!existing) return null;

        const clash = this.db
          .prepare('SELECT id FROM categories WHERE LOWER(name) = LOWER(?) AND id <> ?')
          .get(name, id);
        if (clash) return 'duplicate' as const;

        this.db
          .prepare('UPDATE categories SET name = ?, icon = COALESCE(?, icon) WHERE id = ?')
          .run(name, icon ?? null, id);
        const moved = this.db
          .prepare('UPDATE products SET category = ? WHERE category = ?')
          .run(name, existing.name);

        return { id, name, icon: icon ?? null, productCount: moved.changes } as DbRow;
      });
      return run();
    } catch (error) {
      logger.error('Error renaming category:', error);
      throw new DatabaseError('Failed to rename category');
    }
  }

  async deleteCategory(
    id: string,
    reassignTo?: string
  ): Promise<'deleted' | 'not_found' | { inUse: number } | 'bad_target'> {
    try {
      const run = this.db.transaction(() => {
        const existing = this.db.prepare('SELECT name FROM categories WHERE id = ?').get(id) as
          | { name: string }
          | undefined;
        if (!existing) return 'not_found' as const;

        const { count } = this.db
          .prepare('SELECT COUNT(*) AS count FROM products WHERE category = ?')
          .get(existing.name) as { count: number };

        if (count > 0) {
          if (!reassignTo) return { inUse: count };

          const target = this.db
            .prepare('SELECT name FROM categories WHERE LOWER(name) = LOWER(?) AND id <> ?')
            .get(reassignTo, id) as { name: string } | undefined;
          if (!target) return 'bad_target' as const;

          this.db
            .prepare('UPDATE products SET category = ? WHERE category = ?')
            .run(target.name, existing.name);
        }

        this.db.prepare('DELETE FROM categories WHERE id = ?').run(id);
        return 'deleted' as const;
      });
      return run();
    } catch (error) {
      logger.error('Error deleting category:', error);
      throw new DatabaseError('Failed to delete category');
    }
  }

  /** See the Postgres adapter for the reasoning behind the fallback and ordering. */
  async getLowStockVariants(defaultThreshold: number): Promise<DbRow[]> {
    try {
      const rows = this.db
        .prepare(
          `SELECT v.*, p.id AS product_id, p.name AS product_name, p.category
           FROM product_variants v
           JOIN products p ON p.id = v.product_id
           WHERE v.enabled = 1
             AND v.stock <= COALESCE(v.low_stock_threshold, ?)
           ORDER BY v.stock - COALESCE(v.low_stock_threshold, ?) ASC, p.name ASC`
        )
        .all(defaultThreshold, defaultThreshold) as DbRow[];

      return rows.map((row) => ({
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

  async deleteVariant(productId: string, variantId: string): Promise<'deleted' | 'not_found' | 'last'> {
    try {
      const { count } = this.db
        .prepare('SELECT COUNT(*) AS count FROM product_variants WHERE product_id = ?')
        .get(productId) as { count: number };

      if (count <= 1) {
        const exists = this.db
          .prepare('SELECT id FROM product_variants WHERE id = ? AND product_id = ?')
          .get(variantId, productId);
        return exists ? 'last' : 'not_found';
      }

      const result = this.db
        .prepare('DELETE FROM product_variants WHERE id = ? AND product_id = ?')
        .run(variantId, productId);
      return result.changes > 0 ? 'deleted' : 'not_found';
    } catch (error) {
      logger.error('Error deleting variant:', error);
      throw new DatabaseError('Failed to delete variant');
    }
  }

  // Location Operations

  /** Active locations first, then alphabetical. Each row carries a count of its non-retired registers. */
  async getLocations(orgId: string): Promise<DbRow[]> {
    try {
      const rows = this.db
        .prepare(
          `SELECT l.*,
                  (SELECT COUNT(*) FROM registers r
                   WHERE r.location_id = l.id AND r.status <> 'retired') AS register_count,
                  EXISTS (SELECT 1 FROM orders o JOIN registers rr ON rr.id = o.register_id WHERE rr.location_id = l.id) AS has_sales
           FROM locations l
           WHERE l.org_id = ?
           ORDER BY CASE WHEN l.status = 'active' THEN 0 ELSE 1 END, l.name ASC`
        )
        .all(orgId) as DbRow[];

      return rows.map((row) => ({ ...mapLocation(row), registerCount: Number(row.register_count), hasSales: Boolean(row.has_sales) }));
    } catch (error) {
      logger.error('Error getting locations:', error);
      throw new DatabaseError('Failed to get locations');
    }
  }

  /** The distinct zones locations have set themselves; a location with none inherits the store's. */
  async listLocationTimezones(): Promise<string[]> {
    try {
      const rows = this.db
        .prepare('SELECT DISTINCT timezone FROM locations WHERE timezone IS NOT NULL')
        .all() as DbRow[];
      return rows.map((row) => String(row.timezone));
    } catch (error) {
      logger.error('Error listing location time zones:', error);
      throw new DatabaseError('Failed to list location time zones');
    }
  }

  async getLocationById(id: string): Promise<DbRow | null> {
    try {
      const row = this.db.prepare('SELECT * FROM locations WHERE id = ?').get(id) as DbRow | undefined;
      return row ? mapLocation(row) : null;
    } catch (error) {
      logger.error('Error getting location by id:', error);
      throw new DatabaseError('Failed to get location');
    }
  }

  async createLocation(payload: Record<string, unknown>): Promise<DbRow | 'duplicate_slug'> {
    try {
      const orgId = String(payload.org_id);
      const slug = String(payload.slug);

      const clash = this.db
        .prepare('SELECT id FROM locations WHERE org_id = ? AND slug = ?')
        .get(orgId, slug);
      if (clash) return 'duplicate_slug';

      const id = crypto.randomUUID();
      const now = Date.now();
      this.db
        .prepare(
          `INSERT INTO locations (id, org_id, name, slug, address, city, state, zip, timezone, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          orgId,
          String(payload.name),
          slug,
          (payload.address as string | undefined) ?? null,
          (payload.city as string | undefined) ?? null,
          (payload.state as string | undefined) ?? null,
          (payload.zip as string | undefined) ?? null,
          (payload.timezone as string | null | undefined) ?? null,
          (payload.status as string | undefined) ?? 'active',
          now,
          now
        );

      const row = this.db.prepare('SELECT * FROM locations WHERE id = ?').get(id) as DbRow;
      return mapLocation(row);
    } catch (error) {
      logger.error('Error creating location:', error);
      throw new DatabaseError('Failed to create location');
    }
  }

  /**
   * Partial update, built as a dynamic SET clause rather than COALESCE.
   *
   * COALESCE(?, column) cannot tell "the caller sent null to clear this
   * field" apart from "the caller didn't send this field at all" — both
   * arrive at better-sqlite3 as a bound NULL. That collapses the two into
   * one behavior (keep the existing value), which makes it impossible to
   * ever clear a nullable column such as `address`. So presence is checked
   * with `hasOwnProperty` before a column is included in the update at all;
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
      const existing = this.db.prepare('SELECT * FROM locations WHERE id = ?').get(id) as
        | DbRow
        | undefined;
      if (!existing) return null;

      const has = (key: string) => Object.prototype.hasOwnProperty.call(payload, key);

      if (has('slug') && payload.slug != null) {
        const slug = payload.slug as string;
        if (slug !== existing.slug) {
          const clash = this.db
            .prepare('SELECT id FROM locations WHERE org_id = ? AND slug = ? AND id <> ?')
            .get(existing.org_id, slug, id);
          if (clash) return 'duplicate_slug';
        }
      }

      const sets: string[] = [];
      const values: unknown[] = [];
      const assign = (column: string, value: unknown) => {
        sets.push(`${column} = ?`);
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
        return mapLocation(existing);
      }

      assign('updated_at', Date.now());
      values.push(id);

      this.db.prepare(`UPDATE locations SET ${sets.join(', ')} WHERE id = ?`).run(...values);

      const row = this.db.prepare('SELECT * FROM locations WHERE id = ?').get(id) as DbRow;
      return mapLocation(row);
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
        WHERE r.org_id = ?
      `;
      const params: unknown[] = [filter.orgId];

      if (filter.locationId) {
        query += ' AND r.location_id = ?';
        params.push(filter.locationId);
      }
      if (filter.status) {
        query += ' AND r.status = ?';
        params.push(filter.status);
      }

      query += ' ORDER BY l.name ASC, r.register_number ASC';

      const rows = this.db.prepare(query).all(...params) as DbRow[];
      return rows.map((row) => ({ ...mapRegister(row), locationName: row.location_name }));
    } catch (error) {
      logger.error('Error getting registers:', error);
      throw new DatabaseError('Failed to get registers');
    }
  }

  async getRegisterById(id: string): Promise<DbRow | null> {
    try {
      const row = this.db
        .prepare(
          `SELECT r.*, l.name AS location_name
           FROM registers r
           JOIN locations l ON l.id = r.location_id
           WHERE r.id = ?`
        )
        .get(id) as DbRow | undefined;
      if (!row) return null;
      return { ...mapRegister(row), locationName: row.location_name };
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

      const location = this.db
        .prepare('SELECT org_id FROM locations WHERE id = ?')
        .get(locationId) as { org_id: string } | undefined;
      if (!location || String(location.org_id) !== orgId) return 'bad_location';

      const numberClash = this.db
        .prepare('SELECT id FROM registers WHERE location_id = ? AND register_number = ?')
        .get(locationId, registerNumber);
      if (numberClash) return 'duplicate_number';

      const codeClash = this.db
        .prepare('SELECT id FROM registers WHERE org_id = ? AND display_code = ?')
        .get(orgId, displayCode);
      if (codeClash) return 'duplicate_code';

      const id = crypto.randomUUID();
      const now = Date.now();
      // Flags are bound as 0/1: better-sqlite3 has no boolean bind type, so a
      // raw JS boolean here would throw at the native layer.
      this.db
        .prepare(
          `INSERT INTO registers
            (id, org_id, location_id, name, register_number, display_code, placement, type,
             has_cash_drawer, accepts_cash, can_refund, can_open_drawer_no_sale, require_sign_in,
             idle_lock_seconds, terminal_provider, terminal_device_id, status, created_by,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          orgId,
          locationId,
          String(payload.name),
          registerNumber,
          displayCode,
          (payload.placement as string | undefined) ?? null,
          (payload.type as string | undefined) ?? 'fixed',
          payload.has_cash_drawer !== false ? 1 : 0,
          payload.accepts_cash !== false ? 1 : 0,
          payload.can_refund !== false ? 1 : 0,
          payload.can_open_drawer_no_sale ? 1 : 0,
          payload.require_sign_in ? 1 : 0,
          (payload.idle_lock_seconds as number | undefined) ?? 300,
          (payload.terminal_provider as string | undefined) ?? null,
          (payload.terminal_device_id as string | undefined) ?? null,
          (payload.status as string | undefined) ?? 'pending',
          (payload.created_by as string | undefined) ?? null,
          now,
          now
        );

      const row = this.db.prepare('SELECT * FROM registers WHERE id = ?').get(id) as DbRow;
      return mapRegister(row);
    } catch (error) {
      logger.error('Error creating register:', error);
      throw new DatabaseError('Failed to create register');
    }
  }

  /**
   * Partial update, built as a dynamic SET clause rather than COALESCE —
   * see the comment on `updateLocation` for why. `terminal_provider` and
   * `terminal_device_id` are the case this exists for: unbinding a dead
   * card reader means sending `terminal_provider: null` and having it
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
      const existing = this.db.prepare('SELECT * FROM registers WHERE id = ?').get(id) as
        | DbRow
        | undefined;
      if (!existing) return null;

      const has = (key: string) => Object.prototype.hasOwnProperty.call(payload, key);

      if (has('display_code') && payload.display_code != null) {
        const displayCode = payload.display_code as string;
        if (displayCode !== existing.display_code) {
          const clash = this.db
            .prepare('SELECT id FROM registers WHERE org_id = ? AND display_code = ? AND id <> ?')
            .get(existing.org_id, displayCode, id);
          if (clash) return 'duplicate_code';
        }
      }

      const sets: string[] = [];
      const values: unknown[] = [];
      const assign = (column: string, value: unknown) => {
        sets.push(`${column} = ?`);
        values.push(value);
      };

      // NOT NULL columns: skip rather than write an explicit null. Flags
      // are bound as 0/1: better-sqlite3 has no boolean bind type.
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
        assign('has_cash_drawer', payload.has_cash_drawer ? 1 : 0);
      }
      if (has('accepts_cash') && payload.accepts_cash != null) {
        assign('accepts_cash', payload.accepts_cash ? 1 : 0);
      }
      if (has('can_refund') && payload.can_refund != null) {
        assign('can_refund', payload.can_refund ? 1 : 0);
      }
      if (has('allow_open_price') && payload.allow_open_price != null) {
        assign('allow_open_price', payload.allow_open_price ? 1 : 0);
      }
      if (has('can_open_drawer_no_sale') && payload.can_open_drawer_no_sale != null) {
        assign('can_open_drawer_no_sale', payload.can_open_drawer_no_sale ? 1 : 0);
      }
      if (has('require_sign_in') && payload.require_sign_in != null) {
        assign('require_sign_in', payload.require_sign_in ? 1 : 0);
      }

      // Nullable columns: an explicit null clears them.
      if (has('placement')) assign('placement', payload.placement ?? null);
      if (has('default_campaign_id')) assign('default_campaign_id', payload.default_campaign_id ?? null);
      if (has('terminal_provider')) assign('terminal_provider', payload.terminal_provider ?? null);
      if (has('terminal_device_id')) {
        assign('terminal_device_id', payload.terminal_device_id ?? null);
      }

      if (sets.length === 0) {
        return mapRegister(existing);
      }

      assign('updated_at', Date.now());
      values.push(id);

      this.db.prepare(`UPDATE registers SET ${sets.join(', ')} WHERE id = ?`).run(...values);

      const row = this.db.prepare('SELECT * FROM registers WHERE id = ?').get(id) as DbRow;
      return mapRegister(row);
    } catch (error) {
      logger.error('Error updating register:', error);
      throw new DatabaseError('Failed to update register');
    }
  }

  async setRegisterStatus(id: string, status: string): Promise<DbRow | null> {
    try {
      const now = Date.now();
      const result = this.db
        .prepare('UPDATE registers SET status = ?, updated_at = ? WHERE id = ?')
        .run(status, now, id);
      if (result.changes === 0) return null;

      const row = this.db.prepare('SELECT * FROM registers WHERE id = ?').get(id) as DbRow;
      return mapRegister(row);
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
      const { count } = this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM registers
           WHERE org_id = ? AND status IN ('pending', 'active', 'disabled')`
        )
        .get(orgId) as { count: number };
      return Number(count);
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
      const rows = this.db
        .prepare('SELECT register_number FROM registers WHERE location_id = ? ORDER BY register_number ASC')
        .all(locationId) as { register_number: number }[];
      return rows.map((row) => Number(row.register_number));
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
      const row = this.db
        .prepare('SELECT max_registers, pin_length FROM organizations WHERE id = ?')
        .get(orgId) as { max_registers: number | null; pin_length: number } | undefined;
      if (!row) return null;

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
      const row = this.db
        .prepare('SELECT drawer_variance_threshold_cents FROM organizations WHERE id = ?')
        .get(orgId) as { drawer_variance_threshold_cents: number | null } | undefined;
      if (!row) return null;
      return centsToDollarsOrNull(row.drawer_variance_threshold_cents);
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
      const row = this.db
        .prepare(
          `SELECT * FROM register_credentials
           WHERE register_id = ? AND revoked_at IS NULL AND token_hash IS NULL
           LIMIT 1`
        )
        .get(registerId) as DbRow | undefined;
      return row ? mapRegisterCredential(row) : null;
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
      const row = this.db
        .prepare(
          `SELECT * FROM register_credentials
           WHERE register_id = ? AND revoked_at IS NULL AND token_hash IS NOT NULL
           LIMIT 1`
        )
        .get(registerId) as DbRow | undefined;
      return row ? mapRegisterCredential(row) : null;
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
      const rows = this.db
        .prepare('SELECT * FROM register_credentials WHERE register_id = ? AND revoked_at IS NULL')
        .all(registerId) as DbRow[];
      return rows.map(mapRegisterCredential);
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
      const id = crypto.randomUUID();
      const now = Date.now();
      this.db
        .prepare(
          `INSERT INTO register_credentials
            (id, register_id, pairing_code_prefix, pairing_code_hash, pairing_expires_at, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          payload.registerId,
          payload.pairingCodePrefix,
          payload.pairingCodeHash,
          payload.pairingExpiresAt,
          payload.createdBy,
          now
        );

      const row = this.db.prepare('SELECT * FROM register_credentials WHERE id = ?').get(id) as DbRow;
      return mapRegisterCredential(row);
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
      const rows = this.db
        .prepare('SELECT * FROM register_credentials WHERE pairing_code_prefix = ?')
        .all(prefix) as DbRow[];
      return rows.map(mapRegisterCredential);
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
      const result = this.db
        .prepare(
          `UPDATE register_credentials
           SET token_prefix = ?, token_hash = ?, enrolled_at = ?
           WHERE id = ? AND enrolled_at IS NULL AND revoked_at IS NULL`
        )
        .run(payload.tokenPrefix, payload.tokenHash, payload.enrolledAt, id);
      if (result.changes === 0) return null;

      const row = this.db.prepare('SELECT * FROM register_credentials WHERE id = ?').get(id) as DbRow;
      return mapRegisterCredential(row);
    } catch (error) {
      logger.error('Error redeeming pairing credential:', error);
      throw new DatabaseError('Failed to redeem pairing credential');
    }
  }

  /** Every row sharing a device-token prefix, revoked or not — see the pairing-code equivalent above. */
  async getRegisterCredentialsByTokenPrefix(prefix: string): Promise<DbRow[]> {
    try {
      const rows = this.db
        .prepare('SELECT * FROM register_credentials WHERE token_prefix = ?')
        .all(prefix) as DbRow[];
      return rows.map(mapRegisterCredential);
    } catch (error) {
      logger.error('Error getting register credentials by token prefix:', error);
      throw new DatabaseError('Failed to get register credentials');
    }
  }

  /** Best-effort: a failure to stamp last-used must not fail the request it describes. */
  async touchRegisterCredentialLastUsed(id: string): Promise<void> {
    try {
      this.db.prepare('UPDATE register_credentials SET last_used_at = ? WHERE id = ?').run(Date.now(), id);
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
      const result = this.db
        .prepare(
          `UPDATE register_credentials
           SET revoked_at = ?, revoked_by = ?, revoke_reason = ?
           WHERE id = ? AND revoked_at IS NULL`
        )
        .run(Date.now(), payload.revokedBy, payload.reason, id);
      if (result.changes === 0) return null;

      const row = this.db.prepare('SELECT * FROM register_credentials WHERE id = ?').get(id) as DbRow;
      return mapRegisterCredential(row);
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
      const id = crypto.randomUUID();
      const result = this.db
        .prepare(
          `INSERT INTO customer_displays
            (id, org_id, register_id, is_touch, pairing_code_prefix, pairing_code_hash, pairing_expires_at, created_by, created_at)
           SELECT ?, org_id, id, ?, ?, ?, ?, ?, ? FROM registers WHERE id = ?`
        )
        .run(
          id,
          payload.isTouch ? 1 : 0,
          payload.pairingCodePrefix,
          payload.pairingCodeHash,
          payload.pairingExpiresAt,
          payload.createdBy,
          Date.now(),
          payload.registerId
        );
      if (result.changes === 0) return null;
      const row = this.db.prepare('SELECT * FROM customer_displays WHERE id = ?').get(id) as DbRow;
      return mapCustomerDisplay(row);
    } catch (error) {
      logger.error('Error creating customer display:', error);
      throw new DatabaseError('Failed to create customer display');
    }
  }

  async getCustomerDisplayById(id: string): Promise<DbRow | null> {
    try {
      const row = this.db.prepare('SELECT * FROM customer_displays WHERE id = ?').get(id) as DbRow | undefined;
      return row ? mapCustomerDisplay(row) : null;
    } catch (error) {
      logger.error('Error getting customer display:', error);
      throw new DatabaseError('Failed to get customer display');
    }
  }

  /** Displays not yet revoked, newest first: paired ones and ones still waiting on a code. */
  async listCustomerDisplays(registerId: string): Promise<DbRow[]> {
    try {
      const rows = this.db
        .prepare('SELECT * FROM customer_displays WHERE register_id = ? AND revoked_at IS NULL ORDER BY created_at DESC')
        .all(registerId) as DbRow[];
      return rows.map(mapCustomerDisplay);
    } catch (error) {
      logger.error('Error listing customer displays:', error);
      throw new DatabaseError('Failed to list customer displays');
    }
  }

  async getCustomerDisplaysByPairingPrefix(prefix: string): Promise<DbRow[]> {
    try {
      const rows = this.db
        .prepare('SELECT * FROM customer_displays WHERE pairing_code_prefix = ?')
        .all(prefix) as DbRow[];
      return rows.map(mapCustomerDisplay);
    } catch (error) {
      logger.error('Error getting customer displays by pairing prefix:', error);
      throw new DatabaseError('Failed to get customer displays');
    }
  }

  async getCustomerDisplaysByTokenPrefix(prefix: string): Promise<DbRow[]> {
    try {
      const rows = this.db.prepare('SELECT * FROM customer_displays WHERE token_prefix = ?').all(prefix) as DbRow[];
      return rows.map(mapCustomerDisplay);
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
      const result = this.db
        .prepare(
          `UPDATE customer_displays SET token_prefix = ?, token_hash = ?, enrolled_at = ?
           WHERE id = ? AND enrolled_at IS NULL AND revoked_at IS NULL`
        )
        .run(payload.tokenPrefix, payload.tokenHash, payload.enrolledAt, id);
      if (result.changes === 0) return null;
      return mapCustomerDisplay(this.db.prepare('SELECT * FROM customer_displays WHERE id = ?').get(id) as DbRow);
    } catch (error) {
      logger.error('Error redeeming customer display:', error);
      throw new DatabaseError('Failed to redeem customer display');
    }
  }

  async setCustomerDisplayTouch(id: string, isTouch: boolean): Promise<DbRow | null> {
    try {
      const result = this.db
        .prepare('UPDATE customer_displays SET is_touch = ? WHERE id = ? AND revoked_at IS NULL')
        .run(isTouch ? 1 : 0, id);
      if (result.changes === 0) return null;
      return mapCustomerDisplay(this.db.prepare('SELECT * FROM customer_displays WHERE id = ?').get(id) as DbRow);
    } catch (error) {
      logger.error('Error updating customer display:', error);
      throw new DatabaseError('Failed to update customer display');
    }
  }

  /** Guarded on `revoked_at IS NULL` so revoking twice is a no-op. */
  async revokeCustomerDisplay(id: string, revokedBy: string | null): Promise<DbRow | null> {
    try {
      const result = this.db
        .prepare('UPDATE customer_displays SET revoked_at = ?, revoked_by = ? WHERE id = ? AND revoked_at IS NULL')
        .run(Date.now(), revokedBy, id);
      if (result.changes === 0) return null;
      return mapCustomerDisplay(this.db.prepare('SELECT * FROM customer_displays WHERE id = ?').get(id) as DbRow);
    } catch (error) {
      logger.error('Error revoking customer display:', error);
      throw new DatabaseError('Failed to revoke customer display');
    }
  }

  /** The sale a register's customer display is showing, or null when none was ever reported. */
  async getDisplayState(registerId: string): Promise<DbRow | null> {
    try {
      const row = this.db.prepare('SELECT * FROM display_states WHERE register_id = ?').get(registerId) as DbRow | undefined;
      return row ? mapDisplayState(row) : null;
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
      const result = this.db
        .prepare(
          `INSERT INTO display_states (register_id, org_id, snapshot, base_cents, updated_at)
           SELECT id, org_id, ?, ?, ? FROM registers WHERE id = ?
           ON CONFLICT (register_id) DO UPDATE SET
             snapshot = excluded.snapshot,
             base_cents = excluded.base_cents,
             choice = CASE WHEN ? THEN display_states.choice ELSE NULL END,
             version = display_states.version + 1,
             updated_at = excluded.updated_at
           WHERE display_states.updated_at <= excluded.updated_at`
        )
        .run(JSON.stringify(payload.snapshot), payload.baseCents, payload.updatedAt, payload.registerId, payload.hasSale ? 1 : 0);
      return result.changes > 0;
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
      const result = this.db
        .prepare(
          `UPDATE display_states
           SET snapshot = ?, choice = ?, version = version + 1, updated_at = ?
           WHERE register_id = ? AND version = ?`
        )
        .run(JSON.stringify(payload.snapshot), JSON.stringify(payload.choice), payload.updatedAt, registerId, expectedVersion);
      return result.changes > 0;
    } catch (error) {
      logger.error('Error saving display tip choice:', error);
      throw new DatabaseError('Failed to save display tip choice');
    }
  }

  /** Cheap by design — called on every device heartbeat, roughly once a minute per till. */
  async touchRegisterLastSeen(registerId: string): Promise<DbRow | null> {
    try {
      const now = Date.now();
      const result = this.db
        .prepare('UPDATE registers SET last_seen_at = ?, updated_at = ? WHERE id = ?')
        .run(now, now, registerId);
      if (result.changes === 0) return null;

      const row = this.db.prepare('SELECT * FROM registers WHERE id = ?').get(registerId) as DbRow;
      return mapRegister(row);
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
      const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as DbRow | undefined;
      return row ? mapUserPin(row) : null;
    } catch (error) {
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
   *
   * `COALESCE(org_id, ...)` mirrors `authenticate`'s own fallback
   * (`DEFAULT_ORG_ID` in `auth.ts`): every user seeded before a second
   * organization existed has `org_id IS NULL`, so filtering on a bare
   * equality would make them invisible to PIN sign-in entirely.
   */
  async getActiveUsersWithPin(orgId: string): Promise<DbRow[]> {
    try {
      const rows = this.db
        .prepare(
          `SELECT * FROM users
           WHERE status = 'active' AND pin_hash IS NOT NULL
             AND COALESCE(org_id, ?) = ?`
        )
        .all(DEFAULT_ORG_ID, orgId) as DbRow[];
      return rows.map(mapUserPin);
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
      const rows = this.db
        .prepare(
          `SELECT * FROM users
           WHERE status = 'active' AND pin_hash IS NOT NULL AND can_override = 1
             AND COALESCE(org_id, ?) = ?`
        )
        .all(DEFAULT_ORG_ID, orgId) as DbRow[];
      return rows.map(mapUserPin);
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
      const result = this.db
        .prepare(
          `UPDATE users
           SET pin_hash = ?, pin_set_at = ?, pin_failed_count = 0, pin_locked_until = NULL
           WHERE id = ?`
        )
        .run(payload.pinHash, payload.pinSetAt, userId);
      if (result.changes === 0) return null;

      const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as DbRow;
      return {
        id: String(row.id),
        email: row.email,
        name: row.name,
        status: row.status,
        pinSetAt: row.pin_set_at == null ? null : Number(row.pin_set_at),
      };
    } catch (error) {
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
      this.db
        .prepare('UPDATE users SET pin_failed_count = ?, pin_locked_until = ? WHERE id = ?')
        .run(payload.failedCount, payload.lockedUntil, userId);
    } catch (error) {
      logger.error('Error recording PIN failure:', error);
      throw new DatabaseError('Failed to record PIN failure');
    }
  }

  /** A successful verify resets the counter and clears any lock. */
  async resetPinFailures(userId: string): Promise<void> {
    try {
      this.db
        .prepare('UPDATE users SET pin_failed_count = 0, pin_locked_until = NULL WHERE id = ?')
        .run(userId);
    } catch (error) {
      logger.error('Error resetting PIN failures:', error);
      throw new DatabaseError('Failed to reset PIN failures');
    }
  }

  /** Record a failed password sign-in, and lock the account when the caller says the threshold was hit. */
  async recordPasswordFailure(
    userId: string,
    payload: { failedCount: number; lockedUntil: number | null }
  ): Promise<void> {
    try {
      this.db
        .prepare('UPDATE users SET password_failed_count = ?, password_locked_until = ? WHERE id = ?')
        .run(payload.failedCount, payload.lockedUntil, userId);
    } catch (error) {
      logger.error('Error recording password failure:', error);
      throw new DatabaseError('Failed to record password failure');
    }
  }

  /** A successful sign-in resets the counter and clears any lock. */
  async resetPasswordFailures(userId: string): Promise<void> {
    try {
      this.db
        .prepare('UPDATE users SET password_failed_count = 0, password_locked_until = NULL WHERE id = ?')
        .run(userId);
    } catch (error) {
      logger.error('Error resetting password failures:', error);
      throw new DatabaseError('Failed to reset password failures');
    }
  }

  // ===== Time clock (migration 051) =====

  private readTimeEntries(where: string, params: unknown[], tail = ''): TimeEntry[] {
    const rows = this.db
      .prepare(
        `SELECT e.*, u.name AS user_name FROM time_entries e LEFT JOIN users u ON u.id = e.user_id
         WHERE ${where} ${tail}`
      )
      .all(...params) as DbRow[];
    if (rows.length === 0) return [];
    const marks = rows.map(() => '?').join(',');
    const breaks = this.db
      .prepare(`SELECT * FROM time_breaks WHERE entry_id IN (${marks}) ORDER BY start_at`)
      .all(...rows.map((r) => r.id)) as DbRow[];
    return entriesWithBreaks(rows, breaks);
  }

  /** Null when the user already has an open entry (the partial unique index refuses a second). */
  async clockInTimeEntry(input: NewTimeEntry): Promise<TimeEntry | null> {
    try {
      const id = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO time_entries (id, org_id, user_id, clock_in_at, register_shift_id, event_label, is_volunteer)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(id, input.orgId, input.userId, input.nowMs, input.registerShiftId, input.eventLabel, input.isVolunteer ? 1 : 0);
      return this.readTimeEntries('e.id = ?', [id])[0];
    } catch (error) {
      if ((error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') return null;
      logger.error('Error clocking in:', error);
      throw new DatabaseError('Failed to clock in');
    }
  }

  async getOpenTimeEntry(userId: string): Promise<TimeEntry | null> {
    try {
      return this.readTimeEntries('e.user_id = ? AND e.clock_out_at IS NULL', [userId])[0] ?? null;
    } catch (error) {
      logger.error('Error getting open time entry:', error);
      throw new DatabaseError('Failed to get time entry');
    }
  }

  async getTimeEntry(id: string): Promise<TimeEntry | null> {
    try {
      return this.readTimeEntries('e.id = ?', [id])[0] ?? null;
    } catch (error) {
      logger.error('Error getting time entry:', error);
      throw new DatabaseError('Failed to get time entry');
    }
  }

  /** Closes any open break at the same instant. Null when the entry is not open. */
  async clockOutTimeEntry(entryId: string, nowMs: number): Promise<TimeEntry | null> {
    return this.giftCardTransaction('clock out', () => {
      const result = this.db
        .prepare('UPDATE time_entries SET clock_out_at = ? WHERE id = ? AND clock_out_at IS NULL')
        .run(nowMs, entryId);
      if (result.changes === 0) return null;
      this.db.prepare('UPDATE time_breaks SET end_at = ? WHERE entry_id = ? AND end_at IS NULL').run(nowMs, entryId);
      return this.readTimeEntries('e.id = ?', [entryId])[0];
    });
  }

  /** Null when the entry is closed or a break is already running. */
  async startTimeBreak(entryId: string, orgId: string, nowMs: number): Promise<TimeEntry | null> {
    try {
      const open = this.db.prepare('SELECT 1 FROM time_entries WHERE id = ? AND clock_out_at IS NULL').get(entryId);
      if (!open) return null;
      this.db
        .prepare('INSERT INTO time_breaks (id, org_id, entry_id, start_at) VALUES (?, ?, ?, ?)')
        .run(crypto.randomUUID(), orgId, entryId, nowMs);
      return this.readTimeEntries('e.id = ?', [entryId])[0];
    } catch (error) {
      if ((error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') return null;
      logger.error('Error starting break:', error);
      throw new DatabaseError('Failed to start break');
    }
  }

  /** Null when no break is running. */
  async endTimeBreak(entryId: string, nowMs: number): Promise<TimeEntry | null> {
    try {
      const result = this.db
        .prepare('UPDATE time_breaks SET end_at = ? WHERE entry_id = ? AND end_at IS NULL')
        .run(nowMs, entryId);
      if (result.changes === 0) return null;
      return this.readTimeEntries('e.id = ?', [entryId])[0];
    } catch (error) {
      logger.error('Error ending break:', error);
      throw new DatabaseError('Failed to end break');
    }
  }

  async listTimeEntries(filter: TimeEntryFilter): Promise<TimeEntry[]> {
    try {
      const where = ['e.org_id = ?', 'e.clock_in_at >= ?', 'e.clock_in_at < ?'];
      const params: unknown[] = [filter.orgId, filter.fromMs, filter.toMs];
      if (filter.userId) {
        where.push('e.user_id = ?');
        params.push(filter.userId);
      }
      return this.readTimeEntries(where.join(' AND '), params, 'ORDER BY e.clock_in_at DESC');
    } catch (error) {
      logger.error('Error listing time entries:', error);
      throw new DatabaseError('Failed to list time entries');
    }
  }

  /** Other entries of this user that overlap [fromMs, toMs]; a null `toMs` means still open. */
  async countOverlappingTimeEntries(userId: string, fromMs: number, toMs: number | null, excludeId: string): Promise<number> {
    try {
      const row = this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM time_entries
           WHERE user_id = ? AND id <> ? AND clock_in_at < COALESCE(?, 9007199254740991)
             AND COALESCE(clock_out_at, 9007199254740991) > ?`
        )
        .get(userId, excludeId, toMs, fromMs) as DbRow;
      return Number(row.n);
    } catch (error) {
      logger.error('Error counting overlapping time entries:', error);
      throw new DatabaseError('Failed to check time entries');
    }
  }

  /** Changes the punch times and records the edit in one transaction. Null when the entry is gone. */
  async editTimeEntry(input: TimeEntryEditInput): Promise<TimeEntry | null> {
    return this.giftCardTransaction('edit time entry', () => {
      const result = this.db
        .prepare('UPDATE time_entries SET clock_in_at = ?, clock_out_at = ? WHERE id = ?')
        .run(input.clockInAt, input.clockOutAt, input.entryId);
      if (result.changes === 0) return null;
      this.db
        .prepare(
          `INSERT INTO time_entry_edits (id, org_id, entry_id, editor_id, supervisor_id, reason, before, after, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          crypto.randomUUID(), input.orgId, input.entryId, input.editorId, input.supervisorId, input.reason,
          JSON.stringify(input.before), JSON.stringify({ clockInAt: input.clockInAt, clockOutAt: input.clockOutAt }), input.nowMs
        );
      return this.readTimeEntries('e.id = ?', [input.entryId])[0];
    });
  }

  /**
   * Closes entries open since before `olderThanMs` at clock-in plus `maxMs`, flagged auto_closed, and
   * ends their open breaks at the same instant. `userId` limits it to one person.
   */
  async closeStaleTimeEntries(olderThanMs: number, maxMs: number, userId?: string): Promise<TimeEntry[]> {
    return this.giftCardTransaction('close stale time entries', () => {
      const stale = this.readTimeEntries(
        `e.clock_out_at IS NULL AND e.clock_in_at < ?${userId ? ' AND e.user_id = ?' : ''}`,
        userId ? [olderThanMs, userId] : [olderThanMs]
      );
      for (const entry of stale) {
        const closeAt = entry.clockInAt + maxMs;
        this.db.prepare('UPDATE time_breaks SET end_at = ? WHERE entry_id = ? AND end_at IS NULL').run(closeAt, entry.id);
        this.db.prepare('UPDATE time_entries SET clock_out_at = ?, auto_closed = 1 WHERE id = ?').run(closeAt, entry.id);
      }
      return stale.map((e) => this.readTimeEntries('e.id = ?', [e.id])[0]);
    });
  }

  // Register shifts (migration 018)

  /** The register's currently open shift, if it has one — see migration 018's partial unique index. */
  async getOpenShiftForRegister(registerId: string): Promise<DbRow | null> {
    try {
      const row = this.db
        .prepare('SELECT * FROM register_shifts WHERE register_id = ? AND ended_at IS NULL LIMIT 1')
        .get(registerId) as DbRow | undefined;
      return row ? mapRegisterShift(row) : null;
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
      const row = this.db
        .prepare('SELECT * FROM register_shifts WHERE id = ?')
        .get(shiftId) as DbRow | undefined;
      return row ? mapRegisterShift(row) : null;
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
      const id = crypto.randomUUID();
      const now = Date.now();
      this.db
        .prepare(
          `INSERT INTO register_shifts (id, register_id, user_id, emulated_user_id, started_at, last_activity_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(id, payload.registerId, payload.userId, payload.emulatedUserId ?? null, now, now, now);

      const row = this.db.prepare('SELECT * FROM register_shifts WHERE id = ?').get(id) as DbRow;
      return mapRegisterShift(row);
    } catch (error) {
      logger.error('Error creating register shift:', error);
      throw new DatabaseError('Failed to start shift');
    }
  }

  /** Guarded on `ended_at IS NULL` so ending an already-ended shift twice is a no-op, not a second event. */
  async endRegisterShift(shiftId: string, reason: string): Promise<DbRow | null> {
    try {
      const result = this.db
        .prepare('UPDATE register_shifts SET ended_at = ?, end_reason = ? WHERE id = ? AND ended_at IS NULL')
        .run(Date.now(), reason, shiftId);
      if (result.changes === 0) return null;

      const row = this.db.prepare('SELECT * FROM register_shifts WHERE id = ?').get(shiftId) as DbRow;
      return mapRegisterShift(row);
    } catch (error) {
      logger.error('Error ending register shift:', error);
      throw new DatabaseError('Failed to end shift');
    }
  }

  /** Bump a shift's idle clock. Guarded on `ended_at IS NULL` so a stale client cannot revive an ended shift. */
  async touchRegisterShiftActivity(shiftId: string): Promise<DbRow | null> {
    try {
      const result = this.db
        .prepare('UPDATE register_shifts SET last_activity_at = ? WHERE id = ? AND ended_at IS NULL')
        .run(Date.now(), shiftId);
      if (result.changes === 0) return null;

      const row = this.db.prepare('SELECT * FROM register_shifts WHERE id = ?').get(shiftId) as DbRow;
      return mapRegisterShift(row);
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
      const id = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO register_overrides
            (id, register_id, shift_id, approver_user_id, requested_by_user_id, action,
             grant_prefix, grant_hash, expires_at, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          payload.registerId,
          payload.shiftId,
          payload.approverUserId,
          payload.requestedByUserId,
          payload.action,
          payload.grantPrefix,
          payload.grantHash,
          payload.expiresAt,
          payload.reason,
          Date.now()
        );

      const row = this.db.prepare('SELECT * FROM register_overrides WHERE id = ?').get(id) as DbRow;
      return mapRegisterOverride(row);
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
      const rows = this.db
        .prepare('SELECT * FROM register_overrides WHERE grant_prefix = ?')
        .all(prefix) as DbRow[];
      return rows.map(mapRegisterOverride);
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
      const result = this.db
        .prepare(
          `UPDATE register_overrides
           SET consumed_at = ?, entity = ?, entity_id = ?, before_value = ?, after_value = ?
           WHERE id = ? AND consumed_at IS NULL`
        )
        .run(Date.now(), payload.entity, payload.entityId, payload.beforeValue, payload.afterValue, id);
      if (result.changes === 0) return null;

      const row = this.db.prepare('SELECT * FROM register_overrides WHERE id = ?').get(id) as DbRow;
      return mapRegisterOverride(row);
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
      const conditions = ['r.org_id = ?'];
      const params: unknown[] = [filter.orgId];
      if (filter.registerId) {
        conditions.push('o.register_id = ?');
        params.push(filter.registerId);
      }
      if (filter.approverUserId) {
        conditions.push('o.approver_user_id = ?');
        params.push(filter.approverUserId);
      }
      const where = conditions.join(' AND ');

      const { count } = this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM register_overrides o
           JOIN registers r ON r.id = o.register_id
           WHERE ${where}`
        )
        .get(...params) as { count: number };

      const rows = this.db
        .prepare(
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
           LIMIT ? OFFSET ?`
        )
        .all(...params, filter.limit, filter.offset) as DbRow[];

      return { overrides: rows.map(mapRegisterOverrideSummary), total: Number(count) };
    } catch (error) {
      logger.error('Error getting register overrides:', error);
      throw new DatabaseError('Failed to get override log');
    }
  }

  /**
   * The shift log — counterpart to the Postgres method of the same name; see
   * there for why it is scoped through `registers` rather than an `org_id` of
   * its own.
   *
   * The timestamp comparisons take epoch milliseconds directly, because
   * SQLite stores these columns as INTEGER milliseconds where Postgres stores
   * TIMESTAMP — the one place the two queries genuinely differ.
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
      const conditions = ['r.org_id = ?'];
      const params: unknown[] = [filter.orgId];

      if (filter.registerId) {
        conditions.push('s.register_id = ?');
        params.push(filter.registerId);
      }
      if (filter.locationId) {
        conditions.push('r.location_id = ?');
        params.push(filter.locationId);
      }
      if (filter.userId) {
        conditions.push('s.user_id = ?');
        params.push(filter.userId);
      }
      if (filter.openOnly) {
        conditions.push('s.ended_at IS NULL');
      }
      if (filter.from !== undefined) {
        conditions.push('s.started_at >= ?');
        params.push(filter.from);
      }
      if (filter.to !== undefined) {
        conditions.push('s.started_at <= ?');
        params.push(filter.to);
      }

      const where = conditions.join(' AND ');

      const { count } = this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM register_shifts s
           JOIN registers r ON r.id = s.register_id
           WHERE ${where}`
        )
        .get(...params) as { count: number };

      const rows = this.db
        .prepare(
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
           LIMIT ? OFFSET ?`
        )
        .all(...params, filter.limit, filter.offset) as DbRow[];

      return { shifts: rows.map(mapRegisterShiftSummary), total: Number(count) };
    } catch (error) {
      logger.error('Error getting register shifts:', error);
      throw new DatabaseError('Failed to get the shift log');
    }
  }

}


/** Counterpart to the Postgres mapper; `cart_snapshot` arrives as text here. */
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
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function parseCartSnapshot(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
