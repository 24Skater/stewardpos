import { apiClient } from '../api-client';
import { qs } from './qs';

/** Membership endpoints (`backend/src/api/routes/memberships.ts`, mounted under /api/admin/memberships). */
export type PlanInterval = 'month' | 'quarter' | 'year';
export type SubscriptionStatus = 'active' | 'paused' | 'cancelled' | 'past_due';
export type SubscriptionAction = 'pause' | 'resume' | 'cancel';
/** Same tenders as invoice payments. */
export type MembershipPaymentMethod = 'cash' | 'card' | 'zelle' | 'other' | 'custom';

/** Stored with the plan; `prepaidCreditCents` is cents, the one money field that keeps its unit. */
export interface PlanBenefits {
  discountBps?: number;
  freeItems?: Array<{ productId: string; perPeriod: number }>;
  prepaidCreditCents?: number;
}

export interface MembershipPlan {
  id: string;
  name: string;
  /** Dollars. */
  price: number;
  interval: PlanInterval;
  benefits: PlanBenefits;
  active: boolean;
}

export interface MembershipPlanInput {
  name: string;
  priceCents: number;
  interval: PlanInterval;
  benefits?: PlanBenefits;
  active?: boolean;
}

export interface Subscription {
  id: string;
  customerId: string;
  customerName: string;
  planId: string;
  planName: string;
  /** Dollars. */
  price: number;
  interval: PlanInterval;
  status: SubscriptionStatus;
  /** `YYYY-MM-DD`, in the store's time zone. */
  currentPeriodStart: string;
  nextRenewalAt: string;
  paymentMode: 'manual' | 'card';
  /** A card is kept for automatic renewals; the card itself is only at Stripe. */
  cardOnFile: boolean;
  latestInvoiceId: string | null;
  latestInvoicePaid: boolean;
}

export interface SubscriptionQuery {
  customerId?: string;
  status?: SubscriptionStatus;
}

export interface EnrolRequest {
  customerId: string;
  planId: string;
  startDate?: string;
}

export interface MembershipPaymentRequest {
  method: MembershipPaymentMethod;
  amountCents?: number;
  reference?: string;
  /** The shop's own payment type, for method 'custom'. */
  tenderTypeId?: string;
}

const base = '/api/admin/memberships';

export const membershipsApi = {
  listPlans: () => apiClient.get<MembershipPlan[]>(`${base}/plans`),
  createPlan: (body: MembershipPlanInput) => apiClient.post<MembershipPlan>(`${base}/plans`, body),
  updatePlan: (id: string, body: Partial<MembershipPlanInput>) => apiClient.put<MembershipPlan>(`${base}/plans/${id}`, body),
  listSubscriptions: (query: SubscriptionQuery = {}) => apiClient.get<Subscription[]>(`${base}/subscriptions${qs(query)}`),
  enrol: (body: EnrolRequest) => apiClient.post<Subscription>(`${base}/subscriptions`, body),
  act: (id: string, action: SubscriptionAction) => apiClient.post<Subscription>(`${base}/subscriptions/${id}/${action}`),
  pay: (id: string, body: MembershipPaymentRequest) => apiClient.post<Subscription>(`${base}/subscriptions/${id}/payments`, body),
  beginCardSetup: (id: string) => apiClient.post<{ clientSecret: string }>(`${base}/subscriptions/${id}/card/setup`),
  /** `setupToken` is the confirmed SetupIntent id (`seti_...`). */
  saveCard: (id: string, setupToken: string) => apiClient.post<Subscription>(`${base}/subscriptions/${id}/card`, { setupToken }),
  removeCard: (id: string) => apiClient.delete<Subscription>(`${base}/subscriptions/${id}/card`),
};
