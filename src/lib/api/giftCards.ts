import { apiClient, ApiClientError } from '../api-client';
import { qs } from './qs';

export type GiftCardStatus = 'active' | 'void' | 'expired';
export type GiftCardLedgerKind = 'issue' | 'reload' | 'redeem' | 'void' | 'expire' | 'adjust';

/** A card as the server returns it. There is never a code or hash here; the code exists only in `GiftCardIssued`. */
export interface GiftCard {
  id: string;
  last4: string;
  status: GiftCardStatus;
  /** Epoch milliseconds; null means it never expires. */
  expiresAt: number | null;
  balanceCents: number;
  createdAt?: number;
}

/** Returned once by a sale or an issue; show it, never store it. */
export interface GiftCardIssued {
  id: string;
  code: string;
  last4: string;
  balanceCents?: number;
  amountCents?: number;
  expiresAt: number | null;
}

export interface GiftCardLedgerEntry {
  id: string;
  kind: GiftCardLedgerKind;
  /** Signed cents. */
  amountCents: number;
  orderId: string | null;
  createdAt: number;
}

export interface GiftCardPage {
  cards: GiftCard[];
  total: number;
  hasMore: boolean;
}

/** Gift cards (`backend/src/api/routes/giftCards.ts`). Amounts are integer cents. */
export const giftCardsApi = {
  /** Balance check by code; `orders.write`. A run of wrong codes is locked out with a 429. */
  lookup: (code: string) => apiClient.post<GiftCard>('/api/gift-cards/lookup', { code }),
  /** `discounts.read`. */
  list: async (query: { limit?: number; offset?: number } = {}): Promise<GiftCardPage> => {
    const { data, meta } = await apiClient.getList<GiftCard[]>(`/api/gift-cards${qs(query)}`);
    return { cards: data, total: Number(meta?.total ?? data.length), hasMore: meta?.hasMore === true };
  },
  history: (id: string) => apiClient.get<GiftCardLedgerEntry[]>(`/api/gift-cards/${id}/history`),
  /** The next three need `discounts.write`. */
  issue: (amountCents: number) => apiClient.post<GiftCardIssued>('/api/gift-cards', { amountCents }),
  reload: (id: string, amountCents: number) => apiClient.post<GiftCard>(`/api/gift-cards/${id}/reload`, { amountCents }),
  void: (id: string) => apiClient.post<GiftCard>(`/api/gift-cards/${id}/void`),
};

/**
 * What to tell the cashier. A lockout (5 wrong codes) gets a plain message with the wait; anything
 * else is the server's own message.
 */
export function giftCardErrorMessage(error: unknown, fallback = 'The gift card could not be checked'): string {
  if (error instanceof ApiClientError) {
    const body = error.body as { code?: string; data?: { retryAfterSeconds?: number } } | undefined;
    if (body?.code === 'GIFT_CARD_LOCKED') {
      const minutes = Math.max(1, Math.ceil((body.data?.retryAfterSeconds ?? 900) / 60));
      return `Too many wrong gift card codes. Locked for about ${minutes} minute${minutes === 1 ? '' : 's'}; try again then.`;
    }
    return error.message || fallback;
  }
  return error instanceof Error && error.message ? error.message : fallback;
}
