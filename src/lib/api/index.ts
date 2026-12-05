/**
 * Typed API SDK — the only sanctioned way for the app to reach the backend.
 *
 * One module per backend route file, each function mapping to an endpoint that
 * actually exists. Pages should call these (or the query hooks wrapping them)
 * rather than hand-rolling fetch paths.
 */

export { qs } from './qs';
export * from './types';

export { adminApi } from './admin';
export { campaignsApi } from './campaigns';
export type { Campaign, CampaignFigures, CampaignInput, CampaignReport, CampaignReportQuery, OpenCampaigns } from './campaigns';
export { apiKeysApi } from './apiKeys';
export { authApi } from './auth';
export { componentsApi } from './components';
export { customersApi } from './customers';
export type { CustomerMembership } from './customers';
export { discountsApi } from './discounts';
export { drawerApi } from './drawer';
export { timeClockApi } from './timeClock';
export type {
  EditEntryRequest,
  HoursResponse,
  PersonHours,
  PunchAction,
  PunchRequest,
  PunchResponse,
  TimeBreak,
  TimeClockQuery,
  TimeEntry,
  WeekHours,
} from './timeClock';
export { purchaseOrdersApi, vendorsApi } from './purchaseOrders';
export type {
  NewPurchaseOrder,
  PurchaseOrder,
  PurchaseOrderAction,
  PurchaseOrderDetail,
  PurchaseOrderLine,
  PurchaseOrderPage,
  PurchaseOrderStatus,
  ReceiveLine,
  SuggestedLine,
  SuggestedPurchaseOrder,
  Vendor,
  VendorInput,
} from './purchaseOrders';
export { modifiersApi } from './modifiers';
export type { ModifierGroup, ModifierGroupInput, ModifierOptionInput, ProductModifierBinding } from './modifiers';
export { ordersApi } from './orders';
export { pickupApi } from './pickup';
export type { PickupMove, PickupPayment } from './pickup';
export { productsApi } from './products';
export { categoriesApi } from './categories';
export { registersApi, locationsApi } from './registers';
export { displayApi } from './display';
export type {
  CustomerDisplay,
  DisplayCartRequest,
  DisplayPairingCode,
  DisplaySnapshot,
} from './display';
export { quotesApi } from './quotes';
export type { WithEmailStatus } from './quotes';
export { invoicesApi, parseInvoiceNumber } from './invoices';
export type {
  Invoice,
  InvoiceDetail,
  InvoiceLine,
  InvoicePayment,
  InvoiceStatus,
  InvoicePaymentMethod,
  InvoicePage,
  InvoiceListQuery,
  FromQuoteRequest,
  InvoicePaymentRequest,
} from './invoices';
export { tenderTypesApi } from './tenderTypes';
export type { ReferenceMode, TenderType, TenderTypeInput } from './tenderTypes';
export { accountingApi } from './accounting';
export type {
  AccountMapping,
  AccountMappingInput,
  DailySummary,
  JournalLine,
  JournalRange,
  JournalFormat,
  JournalSourceKind,
  QboCredentialsInput,
  QboEnvironment,
  QboStatus,
  UnmappedSource,
} from './accounting';
export { membershipsApi } from './memberships';
export type {
  EnrolRequest,
  MembershipPaymentMethod,
  MembershipPaymentRequest,
  MembershipPlan,
  MembershipPlanInput,
  PlanBenefits,
  PlanInterval,
  Subscription,
  SubscriptionAction,
  SubscriptionQuery,
  SubscriptionStatus,
} from './memberships';
export { quickKeysApi } from './quickKeys';
export type { QuickKey } from './quickKeys';
export { receiptsApi } from './receipts';
export { reconciliationApi } from './reconciliation';
export { reportsApi } from './reports';
export { returnsApi } from './returns';
export { servicesApi } from './services';
export { storeCreditsApi } from './storeCredits';
export { giftCardsApi, giftCardErrorMessage } from './giftCards';
export { loyaltyApi, isInsufficientPointsError } from './loyalty';
export type {
  LoyaltyLookup,
  LoyaltyMode,
  LoyaltyProgram,
  LoyaltyProgramInput,
  LoyaltyProgramState,
  LoyaltyRequest,
  LoyaltyTier,
} from './loyalty';
export { setupApi } from './setup';
export { taxApi } from './tax';
export type { TaxJurisdiction, TaxRate, TaxClass, TaxClassKind, TaxRateInput, TaxClassInput } from './tax';
export { terminalApi } from './terminal';
export { uploadApi } from './upload';
export { webhooksApi } from './webhooks';

export type {
  CreateUserRequest,
  UpdateUserRequest,
  RoleInput,
  AuditQuery,
  SetPinRequest,
  UserPinState,
  UserPinLockState,
  MessageLogEntry,
  MessageTemplate,
  TemplateChannel,
  TemplatePreview,
  MailStatus,
} from './admin';
export type { AssumedTillSession, TillSession, PortfolioCard, PortfolioFigures } from './auth';
export type {
  ApiAuthentication,
  ApiDocs,
  ApiEndpointGroup,
  ApiKey,
  ApiKeyScope,
  ApiRoute,
  CreateApiKeyRequest,
  CreatedApiKey,
  UpdateApiKeyRequest,
} from './apiKeys';
export type {
  WebhookDelivery,
  WebhookDeliveryStatus,
  WebhookSubscription,
  WebhookSubscriptionWithSecret,
} from './webhooks';
export type {
  DiscountTypeInput,
  DiscountUsageQuery,
  EmployeeDiscountInput,
  PromoCodeInput,
  ValidatePromoRequest,
  ValidatePromoResponse,
  ValidatedPromo,
} from './discounts';
export type {
  Component,
  ComponentCategory,
  ComponentSide,
  ComponentUpdate,
} from './components';
export type { DrawerSession, DrawerSessionStatus } from './drawer';
export type { ReceiptEmailLog, ReceiptSearchQuery } from './receipts';
export type {
  CashierSales,
  DrawerCapabilitySplit,
  DrawerVarianceByRegister,
  NoSaleCount,
  PaymentMix,
  RegisterCapabilityBucket,
  RegisterHourly,
  RegisterHourlyQuery,
  RegisterSales,
  ReportRangeQuery,
  ReturnsByReason,
  ReturnsSummary,
  SalesByDay,
  TaxByRate,
  GiftCardLiability,
  ArAging,
  ArAgingBuckets,
  MarginProduct,
  MarginReport,
  SalesByLocation,
  SalesByRegisterResult,
  SalesSummary,
  TopProduct,
  TopProductsQuery,
} from './reports';
export type {
  CreateReturnItem,
  CreateReturnRequest,
  RefundMethod,
  ReturnCondition,
  ReturnListQuery,
  ReturnReasonCode,
} from './returns';
export type { LowStockItem, ProductQuery, VariantInput } from './products';
export type { Category, CategoryInput, UnmanagedCategory } from './categories';
export type {
  CreateLocationRequest,
  CreateRegisterRequest,
  CurrentShiftResult,
  Location,
  LocationStatus,
  OverrideAction,
  PairDeviceResult,
  Register,
  RegisterListQuery,
  RegisterLiveness,
  RegisterOverride,
  RegisterOverrideQuery,
  RegisterShift,
  RegisterShiftQuery,
  RegisterPairingCode,
  RegisterStatus,
  RegisterType,
  RequestOverrideRequest,
  RequestOverrideResult,
  RevokeRegisterRequest,
  RevokeRegisterResult,
  Shift,
  ShiftCashier,
  ShiftEndReason,
  StartShiftResult,
  UpdateLocationRequest,
  UpdateRegisterRequest,
} from './registers';
export type { CreateServiceRequest, UpdateServiceRequest } from './services';
export type { StoreCredit, StoreCreditStatus } from './storeCredits';
export type { GiftCard, GiftCardIssued, GiftCardLedgerEntry, GiftCardLedgerKind, GiftCardPage, GiftCardStatus } from './giftCards';
export type { CreateQuoteRequest, QuoteItemInput, UpdateQuoteRequest } from './quotes';
export type {
  AuthMethod,
  CompleteSetupRequest,
  DatabaseAdapterName,
  DatabaseConfigInput,
  SetupStatus,
} from './setup';
export type {
  ChargeStatus,
  ConnectionTestResult,
  CreateChargeRequest,
  ReaderStatus,
  TerminalCharge,
  TerminalReader,
} from './terminal';
export type { UploadKind, UploadedFile } from './upload';
