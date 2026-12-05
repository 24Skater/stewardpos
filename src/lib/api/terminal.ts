import type { TipRequest } from "../tips";
import { apiClient } from '../api-client';
import type { EmvReceipt } from './types';
import type { LoyaltyRequest } from './loyalty';

/** Mirrors `ChargeStatus` in `backend/src/terminal/TerminalPort.ts`. */
export type ChargeStatus = 'pending' | 'approved' | 'declined' | 'cancelled' | 'error';

export interface TerminalCharge {
  chargeId: string;
  status: ChargeStatus;
  authCode?: string;
  /** The issuer's reason on a decline — `insufficient_funds`, `lost_card`. */
  declineCode?: string;
  errorMessage?: string;
  /**
   * The server's record of this payment, to hand back when creating the order.
   * It is what ties the money taken to the sale written down.
   */
  attemptId?: string;
  /** What the server actually charged, in minor units. */
  amount?: number;
  /** Card-network required receipt fields, once the payment is confirmed. */
  receipt?: EmvReceipt;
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

export interface CreateChargeRequest {
  /**
   * What is being sold. Deliberately not an amount: the server prices the cart
   * and derives the figure that reaches the card, so the till cannot name a
   * price for its own sale.
   */
  items: Array<{
    productId: string;
    variantId?: string;
    quantity: number;
    notes?: string;
    openPriceCents?: number;
    modifierOptionIds?: string[];
  }>;
  appliedDiscounts?: Array<Record<string, unknown>>;
  tip?: TipRequest;
  /** The server takes the credit's share off the card, and checks it is usable. */
  storeCreditCode?: string;
  /** The server takes the card's share off the reader charge (it only reads the balance; the order redeems). */
  giftCardCode?: string;
  /** Cards sold in this sale, as amounts. */
  giftCards?: Array<{ amountCents: number }>;
  /** A donation on the sale, as an amount. */
  donation?: { amountCents: number };
  /** Points to spend; the server prices them into the charge. */
  loyalty?: LoyaltyRequest;
  /** The customer on the sale; an active membership discounts the cart. */
  customerId?: string;
  /** Must match the sale's own exemption, or the card is charged tax the sale does not carry. */
  taxExemption?: { certificateNumber: string; reason?: string };
  currency?: string;
  readerId?: string;
  description?: string;
}

/** Card-terminal endpoints (`backend/src/api/routes/terminal.ts`). All require auth. */
export const terminalApi = {
  charge: (body: CreateChargeRequest) => apiClient.post<TerminalCharge>('/api/terminal/charge', body),
  status: (chargeId: string) => apiClient.get<TerminalCharge>(`/api/terminal/status/${chargeId}`),
  cancel: (chargeId: string) => apiClient.post<void>(`/api/terminal/cancel/${chargeId}`),
  /** Admin only. */
  listReaders: () => apiClient.get<TerminalReader[]>('/api/terminal/readers'),
  /** Admin only: round-trips the configured provider to verify credentials. */
  test: () => apiClient.post<ConnectionTestResult>('/api/terminal/test'),
};
