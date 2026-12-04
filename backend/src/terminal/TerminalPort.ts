export type ChargeStatus =
  | 'pending'
  | 'approved'
  | 'declined'
  | 'cancelled'
  | 'error';

export interface ChargeMeta {
  orderId?: string;
  readerId?: string;
  description?: string;
  /**
   * A stable key for this checkout attempt, so a retried request re-reads the
   * first result instead of starting a second payment.
   *
   * Supplied by the caller because only the caller knows what "the same
   * attempt" means: a network retry is the same attempt and must reuse the key,
   * while a cashier pressing "try again" after a decline is a new one.
   */
  idempotencyKey?: string;
  /**
   * Key-value pairs stored against the payment at the processor.
   *
   * This is what makes a payout row traceable back to a sale months later, and
   * it is the only link that survives our own database being unavailable — so
   * it carries our ids, never anything about the customer.
   */
  metadata?: Record<string, string>;
}

/**
 * What a chip payment has to put on the customer's receipt.
 *
 * Accepting EMV cards obliges the merchant to print certain fields.
 * `applicationPreferredName` and `dedicatedFileName` (the AID) are required
 * everywhere; `accountType` is required outside the US. The rest are optional
 * on the receipt and are what an issuer asks for when a payment is disputed.
 *
 * Every field is nullable because the processor fills in what the card and
 * reader actually negotiated — a contactless wallet does not produce the same
 * set as an inserted chip.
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

export interface ChargeResult {
  chargeId: string;
  status: ChargeStatus;
  authCode?: string;
  /** The issuer's reason on a decline — `insufficient_funds`, `lost_card`. */
  declineCode?: string;
  /** Card-network required fields, present once a chip payment is confirmed. */
  receipt?: EmvReceipt;
  errorMessage?: string;
}

export type ReaderStatus = 'online' | 'offline' | 'ready' | 'initializing' | 'error';

export interface TerminalReader {
  id: string;
  label: string;
  status: ReaderStatus;
}

export interface ConnectionTestResult {
  success: boolean;
  message: string;
}

/**
 * Sending money back to the card it came from.
 *
 * Distinct from `cancelCharge`, which only releases an authorisation that was
 * never captured. Once a sale is captured — which is every completed sale
 * today — the only way back is a refund against the original charge.
 */
export interface RefundRequest {
  /** The processor's id for the original payment; `orders.card_transaction_id`. */
  chargeId: string;
  /**
   * How much to send back, in the currency's **minor unit**.
   *
   * Omitted means the whole payment. That is deliberate rather than a
   * convenience: passing a total we computed ourselves would put our own
   * rounding between the customer and their money, and the processor already
   * knows to the cent what it took.
   */
  amount?: number;
  reason?: 'duplicate' | 'fraudulent' | 'requested_by_customer';
  /**
   * A stable key for this refund, so a retried request cannot pay out twice.
   *
   * Refunds are the one operation where a duplicate is unrecoverable by us —
   * the money is gone and getting it back is the customer's goodwill, not an
   * API call.
   */
  idempotencyKey?: string;
}

export type RefundStatus = 'pending' | 'succeeded' | 'failed' | 'cancelled';

export interface RefundResult {
  refundId: string;
  status: RefundStatus;
  /** What the processor actually refunded, in minor units. */
  amount: number;
  failureReason?: string;
}

export interface TerminalPort {
  /**
   * True only when the reader can take a card with no connection to the server and have the sale queued.
   * Absent means no: neither the manual nor the Stripe adapter does, so a card is refused offline.
   */
  readonly supportsOffline?: boolean;
  createCharge(amount: number, currency: string, meta: ChargeMeta): Promise<ChargeResult>;
  getChargeStatus(chargeId: string): Promise<ChargeResult>;
  cancelCharge(chargeId: string): Promise<void>;
  /** Throws {@link RefundNotSupportedError} on providers without an implementation. */
  refundCharge(request: RefundRequest): Promise<RefundResult>;
  listReaders(): Promise<TerminalReader[]>;
  testConnection(): Promise<ConnectionTestResult>;
}

/** Whether a card sale may be queued offline on this terminal. */
export function supportsOfflineCard(terminal: TerminalPort): boolean {
  return terminal.supportsOffline === true;
}
