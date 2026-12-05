import { apiClient } from '../api-client';
import { qs } from './qs';

/** One tile of the favorites grid; `registerId` null is the store-wide grid. */
export interface QuickKey {
  id: string;
  registerId: string | null;
  productId: string;
  position: number;
}

/** Favorites grid (`backend/src/api/routes/quickKeys.ts`). */
export const quickKeysApi = {
  /** The grid for the calling register: its own keys, else the store-wide ones. */
  effective: () => apiClient.get<QuickKey[]>('/api/quick-keys/effective'),
  /** Exactly one grid, for the editor; omit `registerId` for the store-wide grid. */
  list: (registerId?: string | null) => apiClient.get<QuickKey[]>(`/api/quick-keys${qs({ registerId: registerId ?? undefined })}`),
  /** Replaces the grid; the order of `productIds` is the order on screen. */
  save: (registerId: string | null, productIds: string[]) =>
    apiClient.put<QuickKey[]>('/api/quick-keys', { registerId, productIds }),
};
