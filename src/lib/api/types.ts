import type { TipRequest } from "../tips";
import type { GiftCardIssued } from "./giftCards";
import type { LoyaltyRequest } from "./loyalty";
import type { TenderType } from "./tenderTypes";

/**
 * The card-network fields a receipt for a chip payment has to carry.
 *
 * `applicationPreferredName` and `dedicatedFileName` (the AID) are required
 * everywhere; `accountType` is required outside the US. Every field is nullable
 * because the processor reports what the card and reader actually negotiated,
 * and a contactless tap does not produce the same set as an inserted chip.
 */
export interface EmvReceipt {
  accountType?: string | null;
  applicationPreferredName?: string | null;
  dedicatedFileName?: string | null;
  authorizationCode?: string | null;
  authorizationResponseCode?: string | null;
  applicationCryptogram?: string | null;
  terminalVerificationResults?: string | null;
  transactionStatusInformation?: string | null;
  cardholderVerificationMethod?: string | null;
}

/**
 * Shared DTO types — the single source of truth for the shapes the REST API
 * exchanges with this client.
 *
 * These describe the *unwrapped* payloads. `api-client` consumes the
 * `{success, data}` envelope, so nothing here models it.
 *
 * **Money.** Every amount is a `number` of **dollars** at this boundary: the
 * backend serialises Postgres `DECIMAL` columns to JSON numbers. Server-side
 * arithmetic works in integer cents (see Phase 3 repricing); do not assume the
 * two representations are interchangeable when writing back.
 *
 * **Casing.** The API speaks camelCase; the adapter layer maps snake_case
 * columns on the way out. Field names here match the JSON exactly.
 *
 * **Nulls.** An absent column serialises as `null`, not as a missing key, so a
 * field marked `?:` here arrives as `null` in practice. The project compiles
 * with `strictNullChecks` off, so that mismatch is invisible to the type
 * checker - guard explicitly (`x != null`) rather than trusting `?:` when the
 * difference between `null` and `undefined` would change behaviour. Tightening
 * this is Phase 7 hardening.
 */

import type { ApiRole, AppRole, RolePermissions } from '../permissions';

export type { AppRole, Permission, RolePermissions, ApiRole } from '../permissions';

// ===== Auth =====

export interface LoginRequest {
  email: string;
  password: string;
}

/** Payload of POST /api/auth/login. */
export interface LoginResponse {
  token: string;
  /**
   * The token's lifetime as the server issued it (e.g. `'24h'`), so the client
   * does not have to assume one. Optional for compatibility with a backend
   * predating this field.
   */
  expiresIn?: string;
  /** A provisioned account on its temporary password: nothing else works until it is changed. */
  mustChangePassword?: boolean;
  user: {
    id: string;
    email: string;
    name: string;
    roleIds: string[];
    roles: ApiRole[];
  };
}

/** Payload of GET /api/auth/session. */
export interface SessionResponse {
  user: {
    id: string;
    email: string;
    name: string;
    roleIds: string[];
    status: string;
    roles: ApiRole[];
  };
}

// ===== Catalog =====

export interface Category {
  id: string;
  name: string;
  icon?: string;
}

/** One named choice on a variant, e.g. { type: 'Flavor', value: 'Mint' }. */
export interface VariantOption {
  type: string;
  value: string;
  sortOrder?: number;
}

export interface ProductVariant {
  id: string;
  size?: string;
  color?: string;
  /** Generic option set; older servers omit it, so read through {@link variantOptions}. */
  options?: VariantOption[];
  priceOverride?: number;
  priceDelta?: number;
  sku?: string;
  barcode?: string;
  stock: number;
  enabled: boolean;
  /**
   * Per-variant override of the store's low-stock threshold.
   *
   * Null means "use the store default" — send an explicit null to clear an
   * override, since omitting the field leaves the stored value alone.
   */
  lowStockThreshold?: number | null;
}

export interface ModifierOption {
  id: string;
  groupId: string;
  name: string;
  /** Dollars; may be negative. */
  priceDelta: number;
  sortOrder: number;
  isDefault: boolean;
  soldOut: boolean;
}

/** A group as one product sells it: the binding's overrides already applied. */
export interface ProductModifierGroup {
  groupId: string;
  name: string;
  sortOrder: number;
  minSelections: number;
  /** Null means no limit. */
  maxSelections: number | null;
  isRequired: boolean;
  options: ModifierOption[];
}

/** A chosen option as snapshotted on an order line. */
export interface OrderItemModifier {
  optionId: string | null;
  name: string;
  priceDelta: number;
}

export interface Product {
  id: string;
  name: string;
  description?: string;
  category: string;
  basePrice: number;
  image?: string;
  barcode?: string;
  taxClassId?: string | null;
  /** Sold at a cashier-entered amount, on registers marked for it. Bounds are cents; null defers to the store default. */
  openPrice?: boolean;
  openPriceMinCents?: number | null;
  openPriceMaxCents?: number | null;
  soldOut?: boolean;
  /** On the catalog list: the register should open the option picker. */
  hasModifiers?: boolean;
  /** Only on `GET /products/:id`. */
  modifierGroups?: ProductModifierGroup[];
  variants: ProductVariant[];
  createdAt: number;
  updatedAt: number;
}

export interface CreateProductRequest {
  name: string;
  description?: string;
  category?: string;
  basePrice: number;
  image?: string;
  barcode?: string;
  taxClassId?: string | null;
  openPrice?: boolean;
  openPriceMinCents?: number | null;
  openPriceMaxCents?: number | null;
  variants?: Omit<ProductVariant, 'id'>[];
}

export interface UpdateProductRequest {
  name?: string;
  description?: string;
  category?: string;
  basePrice?: number;
  image?: string;
  barcode?: string;
  taxClassId?: string | null;
  openPrice?: boolean;
  openPriceMinCents?: number | null;
  openPriceMaxCents?: number | null;
}

/**
 * Effective price of a variant.
 *
 * An override replaces the base price outright; otherwise the delta is added to
 * it. Kept client-side because the cart previews prices before the server
 * reprices the order.
 */
export function calculateVariantPrice(basePrice: number, variant: ProductVariant): number {
  if (variant.priceOverride !== undefined && variant.priceOverride !== null) {
    return variant.priceOverride;
  }
  return basePrice + (variant.priceDelta || 0);
}

/** A variant's options, falling back to its legacy size/color when the server sent none. */
export function variantOptions(variant: ProductVariant): VariantOption[] {
  if (variant.options && variant.options.length > 0) return variant.options;
  const legacy: VariantOption[] = [];
  if (variant.size) legacy.push({ type: 'Size', value: variant.size, sortOrder: 0 });
  if (variant.color) legacy.push({ type: 'Color', value: variant.color, sortOrder: 1 });
  return legacy;
}

export interface OptionTypeChoices {
  name: string;
  sortOrder: number;
  values: string[];
}

/** The option types a product offers across its enabled variants, in sort order, with their values. */
export function optionTypes(variants: ProductVariant[]): OptionTypeChoices[] {
  const byName = new Map<string, OptionTypeChoices>();
  for (const v of variants.filter((x) => x.enabled)) {
    for (const o of variantOptions(v)) {
      const entry = byName.get(o.type) ?? { name: o.type, sortOrder: o.sortOrder ?? 0, values: [] };
      entry.sortOrder = Math.min(entry.sortOrder, o.sortOrder ?? 0);
      if (!entry.values.includes(o.value)) entry.values.push(o.value);
      byName.set(o.type, entry);
    }
  }
  return [...byName.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

// ===== Cart (client-only) =====

/**
 * A line in the register's working cart.
 *
 * Purely local state — it is never returned by the API, only converted into
 * {@link CreateOrderRequest} items at checkout.
 */
export interface CartItem {
  productId: string;
  variantId: string;
  quantity: number;
  price: number;
  nameSnapshot?: string;
  size?: string;
  color?: string;
  notes?: string;
  lineDiscount?: number;
  /** Set when the cashier keyed this line's unit price (cents). Never merged with another line. */
  openPriceCents?: number;
  /** Chosen modifier options; the server prices them, `price` already includes them for display. */
  modifierOptionIds?: string[];
  modifiers?: OrderItemModifier[];
}

// ===== Orders =====

export interface OrderItem {
  id: string;
  orderId: string;
  productId: string;
  variantId: string;
  nameSnapshot: string;
  size?: string;
  color?: string;
  quantity: number;
  unitPrice: number;
  lineDiscount: number;
  lineTotal: number;
  notes?: string;
  modifiers?: OrderItemModifier[];
  /** 'donation' on a donation line, which has no product; absent on lines from before donations. */
  kind?: 'item' | 'donation';
}

export interface OrderTaxLine {
  name: string;
  rateBps: number;
  taxableAmount: number;
  taxAmount: number;
}

/** Asks the server to price the sale with no tax; needs the `taxExemption` feature switch. */
export interface TaxExemption {
  certificateNumber: string;
  reason?: string;
}

export interface Order {
  id: string;
  createdAt: number;
  /** Includes any donation; `donationCents` is the part of it that is a gift. */
  donationCents?: number;
  /** The campaign (fundraiser) the sale is tagged with, if any. */
  campaignId?: string | null;
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  paymentMethod: string;
  customerEmail?: string;
  customerPhone?: string;
  cardTransactionId?: string;
  cardAuthCode?: string;
  /** Card-network required fields, on a sale paid by chip card. */
  cardReceipt?: EmvReceipt | null;
  /**
   * Which till rang this sale and who was on it, in human-readable form.
   *
   * Populated only where the read joins them — a single order fetched for a
   * receipt — and null on an order predating registers or rung before PIN
   * sign-in existed. A receipt that cannot say which lane produced it is
   * exactly the receipt a customer brings back to be argued about.
   */
  registerDisplayCode?: string | null;
  cashierName?: string | null;
  /** Cash handed over, and what was given back. Null on non-cash tenders. */
  amountTendered?: number | null;
  changeGiven?: number | null;
  /** Tip included in `total`; reports keep it out of sales. */
  tip?: number;
  /** The certificate a tax-exempt sale was rung under. */
  taxExemptCertificate?: string | null;
  taxExemptReason?: string | null;
  /** One row per rate charged, as sold; empty on an exempt or untaxed sale. */
  taxLines?: OrderTaxLine[];
  items?: OrderItem[];
  /** One row per tender. `paymentMethod` is the summary: a name, or 'Split'. */
  payments?: Payment[];
  /** Set on orders that arrived from outside the store; all null / defaults on a register sale. */
  externalSource?: string | null;
  externalId?: string | null;
  customerName?: string | null;
  fulfillmentStatus?: FulfillmentStatus | null;
  pickupCode?: string | null;
  /** False for an inbound order the customer pays for at pickup. */
  paid?: boolean;
  /** Set on a sale rung up offline: repriced total minus the total the cashier saw, in cents. Null when equal. */
  offlinePriceDiffCents?: number | null;
  offlineCreatedAt?: number | null;
  priceMismatch?: boolean;
  /**
   * Cards sold in this sale. `code` is present only on the create response and only once: show it,
   * never store it.
   */
  giftCardsIssued?: GiftCardIssued[];
}

/**
 * A discount the register applied, as sent at checkout.
 *
 * The server resolves each against the discount catalog and computes the amount
 * itself — this only identifies *which* discount. `type`/`value` are read only
 * for a `manual` discount, and only from a caller allowed to grant one.
 */
export interface AppliedDiscountRequest {
  source: 'quick_discount' | 'promo_code' | 'manual' | 'employee';
  id?: string;
  code?: string;
  type?: 'percentage' | 'fixed';
  value?: number;
  reason?: string;
}

/** A cart line as `POST /api/orders/quote` accepts it — identifiers only. */
export interface QuoteCartLine {
  productId: string;
  variantId?: string;
  quantity: number;
  notes?: string;
  openPriceCents?: number;
  modifierOptionIds?: string[];
}

export interface QuoteCartRequest {
  items: QuoteCartLine[];
  appliedDiscounts?: AppliedDiscountRequest[];
  taxExemption?: TaxExemption;
  tip?: TipRequest;
  /** Gift cards to sell: an amount, never a price. */
  giftCards?: GiftCardSale[];
  /** A donation: an amount only. One per sale; the server checks it against the store's cap. */
  donation?: DonationSale;
  /** The customer and the points to spend; the server says what they are worth. */
  loyalty?: LoyaltyRequest;
  /** The customer on the sale; an active membership discounts the cart. */
  customerId?: string;
}

/** A gift card sold in a sale. The server prices it; it is never taxed or discounted. */
export interface DonationSale {
  amountCents: number;
}

export interface GiftCardSale {
  amountCents: number;
}

/**
 * What the sale will cost, priced by the server.
 *
 * `appliedDiscounts` lists the discounts it actually honoured, which is not
 * necessarily what was asked for — a discount that has expired or been
 * deactivated since the cart was built is rejected outright.
 */
export interface QuotedCart {
  items: OrderItem[];
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  /** Includes `tip`. */
  total: number;
  tip?: number;
  appliedDiscounts: Array<{
    source: string;
    id?: string;
    code?: string;
    name: string;
    type: 'percentage' | 'fixed';
    value: number;
    amount: number;
  }>;
  /** Points spent and what the server says they are worth; already inside `discountTotal`. */
  loyaltyRedemption?: { customerId: string; points: number; discountCents: number } | null;
}

export type TenderMethod = 'cash' | 'card' | 'store_credit' | 'gift_card' | 'zelle' | 'other' | 'membership_credit' | 'custom';

/** Where an inbound pickup order is in its life; null on a register sale. */
export type FulfillmentStatus =
  | 'SUBMITTED'
  | 'CONFIRMED'
  | 'READY'
  | 'AWAITING_PICKUP'
  | 'PICKED_UP'
  | 'COMPLETED'
  | 'CANCELED'
  | 'REFUNDED';

/** One tender against a sale. Amounts must add up to the server's total. */
export interface PaymentRequest {
  method: TenderMethod;
  /** The amount applied to the sale — for cash, its share, not what was handed over. */
  amount: number;
  /** A store credit code, a card transaction id, a Zelle confirmation. */
  reference?: string;
  /** Which of the shop's own payment types a 'custom' payment is. */
  tenderTypeId?: string;
}

export interface Payment {
  id: string;
  orderId: string;
  method: TenderMethod;
  amount: number;
  reference?: string | null;
  /** For a 'custom' payment: its type and the name it was rung under. */
  tenderTypeId?: string | null;
  tenderName?: string | null;
  createdAt: number;
}

export interface CreateOrderRequest {
  items: Array<{
    productId: string;
    variantId?: string;
    nameSnapshot: string;
    size?: string;
    color?: string;
    quantity: number;
    unitPrice: number;
    lineDiscount?: number;
    lineTotal: number;
    notes?: string;
    /** The one price the server will take from a till; see the open-price rules. */
    openPriceCents?: number;
    modifierOptionIds?: string[];
  }>;
  subtotal: number;
  /**
   * Ignored by the server, which reprices. Send `appliedDiscounts` to actually
   * take money off.
   */
  discountTotal?: number;
  taxTotal?: number;
  total: number;
  appliedDiscounts?: AppliedDiscountRequest[];
  /** The server turns this into cents; it never trusts a client total. */
  tip?: TipRequest;
  taxExemption?: TaxExemption;
  /** Cards sold in this sale, as amounts. Send these, never a price in `items`. */
  giftCards?: GiftCardSale[];
  /** A donation: an amount only; never taxed or discounted, and the server checks it. */
  donation?: DonationSale;
  /** The campaign chosen at the register; null clears the register's default, absent takes it. */
  campaignId?: string | null;
  loyalty?: LoyaltyRequest;
  /** The customer on the sale; an active membership discounts the cart. */
  customerId?: string;
  paymentMethod: string;
  /** Cash handed over; the server computes the change against the cash portion. */
  cashTendered?: number;
  /**
   * How the sale was paid, when split across tenders. Omit for a single tender
   * and `paymentMethod` covers the whole sale.
   */
  payments?: PaymentRequest[];
  customerEmail?: string;
  customerPhone?: string;
  cardTransactionId?: string;
  cardAuthCode?: string;
  /** Card-network required fields, as the processor reported them. */
  cardReceipt?: EmvReceipt;
  /**
   * The payment attempt this sale settles, from `POST /api/terminal/charge`.
   *
   * The server checks the card portion of the tender against what it actually
   * charged before writing the order, so a sale can never quietly disagree with
   * the money taken.
   */
  attemptId?: string;
  /** Queued offline sale: the till's client UUID. A replay returns the first order. */
  idempotencyKey?: string;
  /** When the cashier rang the sale offline (epoch ms). */
  offlineCreatedAt?: number;
  /** The total the cashier saw, in cents. The server reprices; this only lets it flag a difference. */
  shownTotalCents?: number;
  /** The org the till queued the sale under; the server refuses a mismatch with 409. */
  orgId?: string;
}

// ===== Customers =====

export interface Customer {
  id: string;
  name: string;
  org?: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
  notes?: string;
  /** Default certificate offered when this customer's sale is rung tax exempt. */
  taxExemptCertificate?: string | null;
  tags?: string[];
  /** True when texts are blocked for this phone (STOP reply or the do-not-text box). Absent on save means unchanged. */
  smsOptedOut?: boolean;
  lastOrderAt?: number;
  lifetimeValue?: number;
  createdAt: number;
  updatedAt: number;
}

export interface CreateCustomerRequest {
  name: string;
  org?: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
  notes?: string;
  taxExemptCertificate?: string;
}

export type UpdateCustomerRequest = Partial<CreateCustomerRequest>;

// ===== Services & quotes =====

/** Mirrors the `unitType` enum in `backend/src/api/routes/services.ts`. */
export type ServiceUnitType = 'flat' | 'hourly' | 'daily' | 'per_item';

export interface Service {
  id: string;
  name: string;
  category: string;
  description?: string;
  basePrice?: number;
  unitType: ServiceUnitType;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface QuoteItem {
  id: string;
  quoteId?: string;
  serviceId?: string;
  /** Joined from `services.name` when the line references a catalog service. */
  serviceName?: string;
  productId?: string;
  variantId?: string;
  modifierOptionIds?: string[];
  notes?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export type QuoteStatus =
  | 'draft'
  | 'sent'
  | 'accepted'
  | 'rejected'
  | 'completed'
  | 'cancelled';

export interface Quote {
  id: string;
  customerId?: string;
  /** Joined from the customer record; not a column on `quotes`. */
  customerName?: string;
  customerEmail?: string;
  status: QuoteStatus;
  subtotal: number;
  taxTotal: number;
  total: number;
  notes?: string;
  createdAt: number;
  expiresAt?: number;
  items: QuoteItem[];
}

// ===== Admin: users, roles, settings, audit =====

export interface Role {
  id: string;
  name: string;
  /** Set only on the built-in archetypes; custom roles leave it unset. */
  systemRole?: AppRole;
  permissions: RolePermissions;
}

/**
 * A staff account as the API returns it.
 *
 * No password hash: that column never leaves the server.
 */
export interface User {
  id: string;
  email: string;
  name: string;
  roleIds: string[];
  status: 'active' | 'inactive';
  /**
   * Epoch ms the current till PIN was set, or null if there is none.
   *
   * The PIN itself is never here and never can be — the backend stores only a
   * bcrypt hash. This says a PIN exists, nothing more.
   */
  pinSetAt?: number | null;
  /** Epoch ms the PIN lockout lapses, or null. A past value means it already has. */
  pinLockedUntil?: number | null;
  /** Hosted: this person has not accepted their invitation yet, so it can be sent again. */
  invitePending?: boolean;
  /** Epoch ms while the account is locked out of password sign-in, else null. */
  passwordLockedUntil?: number | null;
  lastLoginAt?: number;
  /** May approve a manager override at the till. */
  canOverride?: boolean;
  createdAt: number;
}

/** Which tenders the register offers, and how the card one is wired. */
export interface PaymentMethodsConfig {
  cash?: { enabled: boolean };
  card?: { enabled: boolean; provider?: string };
}

/**
 * Per-provider terminal credentials.
 *
 * Only the keys for the configured `card.provider` are meaningful. These are
 * write-mostly: the settings form posts them, and the server uses them to build
 * a terminal adapter.
 */
export interface TerminalCredentials {
  stripeSecretKey?: string;
  stripeTerminalLocationId?: string;
  stripeReaderId?: string;
  squareAccessToken?: string;
  squareLocationId?: string;
  squareDeviceId?: string;
  cloverApiToken?: string;
  cloverMerchantId?: string;
  cloverDeviceId?: string;
  verifoneApiKey?: string;
  verifoneTerminalId?: string;
  verifoneMerchantId?: string;
  dejavooApiKey?: string;
  dejavooTerminalId?: string;
  dejavooMerchantId?: string;
}

/**
 * The free-form `settings.config` JSON column.
 *
 * The backend validates it only as `z.record(z.any())`, so this describes the
 * keys the app actually reads and writes rather than a guaranteed schema - treat
 * every field as possibly absent.
 */
export interface StoreConfig {
  authMethods?: {
    local?: boolean;
    google?: boolean;
    oidc?: boolean;
  };
  demoMode?: boolean;
  paymentMethods?: PaymentMethodsConfig;
  /**
   * Write-only. The server strips these from every response, so this is set when
   * *sending* new keys and is always absent on read - see
   * {@link StoreConfig.terminalCredentialsConfigured}. Omit it (or send `{}`) to
   * leave the stored keys untouched.
   */
  terminalCredentials?: TerminalCredentials;
  /** Stripe publishable key (`pk_...`). Public by design, so unlike the secret key it is returned on read; the card form for memberships needs it. */
  stripePublishableKey?: string;
  /** Read-only: whether any terminal credential is stored. */
  terminalCredentialsConfigured?: boolean;
  /** Tip presets in basis points (1800 = 18%); needs `features.tips`. */
  tipPresetsBps?: number[];
  tipAllowCustom?: boolean;
  /** Most a custom tip may be; absent means 100% of the pre-tax sale. Needs `features.tips`. */
  tipCustomCap?: { type: 'percent'; bps: number } | { type: 'fixed'; cents: number } | { type: 'none' };
  /** Gift card amounts offered as one-tap buttons, in cents; needs `features.giftCards`. */
  giftCardPresetsCents?: number[];
  /** Donation: one-tap amounts and the most one may be, in cents; the receipt label and an optional note. Needs `features.donations`. */
  donationPresetsCents?: number[];
  donationMaxCents?: number;
  donationLabel?: string;
  donationReceiptNote?: string | null;
  /** Most a gift card may cover on a sale rung up offline, in cents; 0 or absent means none. */
  offlineGiftCardCapCents?: number;
  /** Store-wide bounds for open prices, in cents, when a product sets none. */
  openPriceMinCents?: number;
  openPriceMaxCents?: number;
}

export interface Settings {
  taxRateDefault: number;
  storeName: string;
  storeEmail: string;
  storePhone: string;
  timezone?: string;
  logoUrl?: string;
  iconUrl?: string;
  brandColor?: string;
  config?: StoreConfig;
  // Receipt branding (migration 005)
  storeAddress?: string;
  storeCity?: string;
  storeState?: string;
  storeZip?: string;
  storeNumber?: string;
  receiptLogoUrl?: string;
  receiptHeaderText?: string;
  receiptFooterText?: string;
  receiptShowLogo?: boolean;
  receiptShowBarcode?: boolean;
  features?: Record<string, boolean>;
  providers?: Record<string, unknown>;
  /** The enabled payment types the register offers after the built-in ones, in sort order (read-only). */
  tenderTypes?: TenderType[];
}

export type UpdateSettingsRequest = Partial<Settings>;

export interface AuditLog {
  id: string;
  timestamp: number;
  userId: string;
  action: string;
  entity: string;
  entityId: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

// ===== Returns (migration 003) =====

export type ReturnStatus = 'pending' | 'approved' | 'completed' | 'rejected';
export type ReturnKind = 'return' | 'exchange' | 'void';

export interface ReturnItem {
  id: string;
  productId: string;
  variantId?: string;
  nameSnapshot: string;
  size?: string;
  color?: string;
  originalQuantity: number;
  returnQuantity: number;
  unitPrice: number;
  lineTotal: number;
  condition: string;
  restocked: boolean;
  notes?: string;
}

export interface Return {
  id: string;
  originalOrderId: string;
  returnNumber: string;
  returnType: ReturnKind;
  status: ReturnStatus;
  customerEmail?: string;
  customerPhone?: string;
  customerId?: string;
  customerName?: string;
  subtotal: number;
  taxTotal: number;
  total: number;
  refundMethod?: string;
  refundStatus: string;
  refundProcessedAt?: number;
  storeCreditAmount: number;
  storeCreditCode?: string;
  reasonCode?: string;
  reasonDetails?: string;
  internalNotes?: string;
  restockItems: boolean;
  restockingFee: number;
  createdByName?: string;
  approvedByName?: string;
  originalOrderTotal?: number;
  createdAt: number;
  updatedAt: number;
  items?: ReturnItem[];
}

export interface ReturnStats {
  totalReturns: number;
  completedReturns: number;
  pendingReturns: number;
  rejectedReturns: number;
  totalRefunded: number;
  totalStoreCredits: number;
  uniqueCustomers: number;
}

// ===== Discounts (migration 004) =====

export interface DiscountType {
  id: string;
  name: string;
  description?: string;
  code?: string;
  discountType: 'percentage' | 'fixed' | 'buy_x_get_y';
  discountValue: number;
  minPurchase: number;
  maxDiscount?: number | null;
  appliesTo: string;
  applicableIds: string[];
  requiresApproval: boolean;
  approvalThreshold?: number | null;
  requiresEmployeeId: boolean;
  displayOrder: number;
  color: string;
  icon?: string;
  showInPos: boolean;
  isActive: boolean;
  createdAt: number;
}

export interface PromoCode {
  id: string;
  code: string;
  name: string;
  description?: string;
  discountType: 'percentage' | 'fixed' | 'free_shipping' | 'buy_x_get_y' | 'free_item';
  discountValue: number;
  minPurchase: number;
  maxDiscount?: number | null;
  maxUses?: number | null;
  maxUsesPerCustomer: number;
  currentUses: number;
  startsAt: number;
  expiresAt?: number | null;
  firstOrderOnly: boolean;
  stackable: boolean;
  isActive: boolean;
  createdAt: number;
  createdByName?: string;
}

export interface EmployeeDiscount {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  discountPercentage: number;
  maxDiscountAmount?: number | null;
  currentMonthUsage: number;
  requiresManagerApprovalAbove?: number | null;
  isActive: boolean;
  approvedByName?: string;
  approvedAt?: number;
}

/** Aggregate discount figures shown on the summary cards. */
export interface DiscountStats {
  totalDiscounts: number;
  totalDiscountAmount: number;
}
