import { apiClient, ApiClientError } from '../api-client';

export type LoyaltyMode = 'internal' | 'external' | 'off';

export interface LoyaltyTier {
  name: string;
  minPoints: number;
  multiplier: number;
}

export interface LoyaltyProgram {
  id: string;
  name: string;
  description: string | null;
  /** Points earned per $1 of net sales. */
  pointsPerDollar: number;
  /** Points that are worth $1 when spent. */
  pointsRedemptionRate: number;
  minPointsRedemption: number;
  tiers: LoyaltyTier[];
  isActive: boolean;
}

export type LoyaltyProgramInput = Omit<LoyaltyProgram, 'id' | 'isActive' | 'description'> & { description?: string | null };

/** `program` is null until a manager saves one. */
export interface LoyaltyProgramState {
  mode: LoyaltyMode;
  program: LoyaltyProgram | null;
}

export interface LoyaltyLookup {
  mode: LoyaltyMode;
  /** False when the customer cannot earn or redeem here (off, external, or no program yet). */
  enabled: boolean;
  points: number;
  lifetimePoints: number;
  tier: string | null;
  redemptionRate: number | null;
  minPointsRedemption: number | null;
  externalId: string | null;
}

/** What a register sends on a quote, a sale or a card charge. The server prices the points. */
export interface LoyaltyRequest {
  customerId: string;
  redeemPoints?: number;
}

/** Loyalty (`backend/src/api/routes/loyalty.ts`). */
export const loyaltyApi = {
  /** `customers.read`. */
  program: () => apiClient.get<LoyaltyProgramState>('/api/loyalty/program'),
  /** `discounts.write`. */
  saveProgram: (body: LoyaltyProgramInput) => apiClient.put<LoyaltyProgram>('/api/loyalty/program', body),
  /** `customers.read`. */
  lookup: (customerId: string) => apiClient.get<LoyaltyLookup>(`/api/loyalty/customers/${customerId}`),
  /** `customers.write`; external provider only. A null id clears it. */
  setExternalId: (customerId: string, externalId: string | null) =>
    apiClient.put<{ externalId: string | null }>(`/api/loyalty/customers/${customerId}/external-id`, { externalId }),
};

/** The checkout refusal that means another register spent the points first. */
export function isInsufficientPointsError(error: unknown): boolean {
  if (!(error instanceof ApiClientError) || error.status !== 409) return false;
  return (error.body as { code?: string } | undefined)?.code === 'LOYALTY_INSUFFICIENT_POINTS';
}
