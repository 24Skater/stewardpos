import { apiClient } from '../api-client';
import { qs } from './qs';
import type { FulfillmentStatus, Order, TenderMethod } from './types';

/** The states the server lets a caller move an order to (`backend/src/api/routes/pickup.ts`). */
export type PickupMove = Extract<FulfillmentStatus, 'CONFIRMED' | 'READY' | 'AWAITING_PICKUP' | 'PICKED_UP' | 'COMPLETED'>;

export interface PickupPayment {
  method: TenderMethod;
  /** Dollars; the server checks the tender adds up to the stored order total. */
  amount: number;
  reference?: string;
  /** The shop's own payment type, for method 'custom'. */
  tenderTypeId?: string;
}

/**
 * Pickup endpoints. `list` never returns a single guess: a pickup code is not unique, so the caller
 * always gets every match and chooses. There is no field for a price anywhere here.
 */
export const pickupApi = {
  /** With no `q`, the orders waiting at the counter; with `q`, every open order matching a code, name or phone digits. */
  list: (q?: string) => apiClient.get<Order[]>(`/api/pickup/orders${qs({ q: q?.trim() })}`),
  move: (id: string, status: PickupMove) => apiClient.post<Order>(`/api/pickup/orders/${id}/status`, { status }),
  pay: (id: string, body: { payments: PickupPayment[]; cashTendered?: number; attemptId?: string }) =>
    apiClient.post<Order>(`/api/pickup/orders/${id}/pay`, body),
  /** Starts a card charge on this register's reader for the order's stored total; pay with the attemptId once approved. */
  cardCharge: (id: string) => apiClient.post<{ attemptId: string; chargeId: string }>(`/api/pickup/orders/${id}/card-charge`, {}),
  /** True when this register has a terminal, so Card may be offered. */
  cardTerminal: () => apiClient.get<{ available: boolean }>('/api/pickup/card-terminal'),
};
