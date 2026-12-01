import { apiClient } from '../api-client';
import type { TipRequest } from '../tips';

/** What a customer display may show (`backend/src/services/displayHub.ts`). All money is integer cents. */
export interface DisplayLine {
  name: string;
  quantity: number;
  lineTotalCents: number;
}

export interface TipPrompt {
  presets: { bps: number; cents: number }[];
  allowCustom: boolean;
  selectedCents: number;
}

export type DisplayPaymentStatus = 'idle' | 'paying' | 'paid';

export interface DisplayView {
  lines: DisplayLine[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  tipCents: number;
  totalCents: number;
  tipPrompt: TipPrompt | null;
  paymentStatus: DisplayPaymentStatus;
  thankYou: boolean;
  brand: { storeName: string | null; logoUrl: string | null };
}

/** The cart a register pushes. Prices are the server's to decide, so none are sent. */
export interface DisplayCartRequest {
  items: Array<{
    productId: string;
    variantId?: string;
    quantity: number;
    notes?: string;
    modifierOptionIds?: string[];
    openPriceCents?: number;
  }>;
  giftCards?: Array<{ amountCents: number }>;
  appliedDiscounts?: Array<Record<string, unknown>>;
  taxExemption?: { certificateNumber: string; reason?: string };
  loyalty?: { customerId: string; redeemPoints?: number };
  paymentStatus: DisplayPaymentStatus;
}

export interface CustomerDisplayDevice {
  id: string;
  registerId: string;
  isTouch: boolean;
  paired: boolean;
  pairingExpiresAt: number | null;
  createdAt: number;
}

export interface CreatedCustomerDisplay extends CustomerDisplayDevice {
  code: string;
  formattedCode: string;
}

const BASE = '/api/display';
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '';

/** Register and admin calls: session-authenticated like every other screen. */
export const displayApi = {
  pushCart: (body: DisplayCartRequest) =>
    apiClient.put<{ view: DisplayView; tip: TipRequest | null }>(`${BASE}/cart`, body),
  chosenTip: () => apiClient.get<{ tip: TipRequest | null }>(`${BASE}/tip`),
  list: (registerId?: string) =>
    apiClient.get<CustomerDisplayDevice[]>(`${BASE}/devices${registerId ? `?registerId=${encodeURIComponent(registerId)}` : ''}`),
  create: (body: { registerId: string; isTouch: boolean }) => apiClient.post<CreatedCustomerDisplay>(`${BASE}/devices`, body),
  setTouch: (id: string, isTouch: boolean) => apiClient.patch<CustomerDisplayDevice>(`${BASE}/devices/${id}`, { isTouch }),
  revoke: (id: string) => apiClient.delete<void>(`${BASE}/devices/${id}`),
};

/**
 * The display screen itself. It has no session, only its own token, so it uses plain `fetch`: the
 * shared client would treat a 401 here as the signed-in user's session ending.
 */
export class DisplayAuthError extends Error {}

async function displayFetch<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, init);
  const body = (await response.json().catch(() => ({}))) as { data?: T; error?: string; message?: string };
  if (response.status === 401) throw new DisplayAuthError(body.error ?? 'Not authorised');
  if (!response.ok) throw new Error(body.error ?? body.message ?? 'Request failed');
  return body.data as T;
}

export async function pairDisplay(code: string): Promise<{ token: string; isTouch: boolean }> {
  return displayFetch(`${BASE}/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
}

export async function sendDisplayTip(token: string, tip: TipRequest): Promise<void> {
  await displayFetch(`${BASE}/tip`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Display-Token': token },
    body: JSON.stringify(tip),
  });
}

/**
 * Read the server-sent event stream with fetch (EventSource cannot set the token header). Resolves
 * when the stream ends; rejects with DisplayAuthError on 401. Abort the signal to stop.
 */
export async function streamDisplay(token: string, onView: (view: DisplayView) => void, signal: AbortSignal): Promise<void> {
  const response = await fetch(`${API_BASE_URL}${BASE}/stream`, { headers: { 'X-Display-Token': token }, signal });
  if (response.status === 401) throw new DisplayAuthError('Not authorised');
  if (!response.ok || !response.body) throw new Error('The display stream is unavailable');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      if (frame.startsWith('data: ')) onView(JSON.parse(frame.slice(6)) as DisplayView);
    }
  }
}

/** Same-browser fallback between the register window and a display window it opened. */
export const DISPLAY_CHANNEL = 'steward-customer-display';
