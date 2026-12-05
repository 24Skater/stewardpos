import { apiClient } from '../api-client';
import type { TipRequest } from '../tips';

/** One line as the customer sees it. Mirrors `DisplayLine` in `backend/src/services/displayHub.ts`. */
export interface DisplayLine {
  name: string;
  options: string[];
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
}

export interface DisplayTipPrompt {
  options: Array<{ presetBps: number; tipCents: number }>;
  allowCustom: boolean;
  maxCustomCents: number;
}

export type DisplayPaymentStatus = 'idle' | 'cart' | 'paying' | 'paid';

export interface DisplayBranding {
  storeName: string | null;
  logoUrl: string | null;
}

/** What a display shows. All amounts are priced by the server. */
export interface DisplaySnapshot {
  lines: DisplayLine[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  tipCents: number;
  totalCents: number;
  tipPrompt: DisplayTipPrompt | null;
  paymentStatus: DisplayPaymentStatus;
  thankYou: boolean;
  branding?: DisplayBranding;
}

/** A display as the admin screen lists it; never carries a code, token or hash. */
export interface CustomerDisplay {
  id: string;
  registerId: string;
  isTouch: boolean;
  status: 'waiting' | 'paired';
  pairingExpiresAt: number | null;
  createdAt: number;
  enrolledAt: number | null;
}

export interface DisplayPairingCode {
  display: CustomerDisplay;
  code: string;
  formattedCode: string;
  expiresAt: number;
}

/** What the register reports: what is in the cart, never what it costs. */
export interface DisplayCartRequest {
  items: Array<{
    productId: string;
    variantId?: string;
    quantity: number;
    notes?: string;
    openPriceCents?: number;
    modifierOptionIds?: string[];
  }>;
  giftCards?: Array<{ amountCents: number }>;
  donation?: { amountCents: number };
  appliedDiscounts?: object[];
  tip?: TipRequest;
  taxExemption?: { certificateNumber: string; reason?: string };
  loyalty?: { customerId: string; redeemPoints?: number };
  /** The customer on the sale; an active membership discounts the cart. */
  customerId?: string;
  paymentStatus?: 'cart' | 'paying' | 'paid';
}

export interface DisplayTipChoice {
  id: string;
  tip: TipRequest;
}

/** Register and admin side of the customer display. The display itself talks through `customer-display-client.ts`. */
export const displayApi = {
  list: (registerId: string) => apiClient.get<CustomerDisplay[]>(`/api/registers/${registerId}/displays`),
  /** Issue a pairing code for a new display. Shown once. */
  create: (registerId: string, isTouch: boolean) =>
    apiClient.post<DisplayPairingCode>(`/api/registers/${registerId}/displays`, { isTouch }),
  setTouch: (registerId: string, displayId: string, isTouch: boolean) =>
    apiClient.patch<CustomerDisplay>(`/api/registers/${registerId}/displays/${displayId}`, { isTouch }),
  revoke: (registerId: string, displayId: string) =>
    apiClient.post<void>(`/api/registers/${registerId}/displays/${displayId}/revoke`),
  /** Report the cart; the reply is the read-only snapshot, for mirroring to a screen in this browser. */
  putCart: (body: DisplayCartRequest) => apiClient.put<DisplaySnapshot>('/api/display/cart', body),
  /** The tip the customer last picked on the display, or null. */
  choice: () => apiClient.get<DisplayTipChoice | null>('/api/display/choice'),
};
