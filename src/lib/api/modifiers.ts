import { apiClient } from '../api-client';
import type { ModifierOption, ProductModifierGroup } from './types';

export interface ModifierGroup {
  id: string;
  name: string;
  defaultMinSelections: number;
  /** Null means no limit. */
  defaultMaxSelections: number | null;
  defaultIsRequired: boolean;
  options: ModifierOption[];
}

export type ModifierGroupInput = Omit<ModifierGroup, 'id' | 'options'>;
export type ModifierOptionInput = Omit<ModifierOption, 'id' | 'groupId'>;

/** Null overrides inherit the group default. */
export interface ProductModifierBinding {
  groupId: string;
  sortOrder: number;
  overrideMin: number | null;
  overrideMax: number | null;
  overrideIsRequired: boolean | null;
}

const BASE = '/api/admin/modifiers';

/** Modifier admin (`backend/src/api/routes/modifiers.ts`). Option prices are dollars. */
export const modifiersApi = {
  groups: {
    list: () => apiClient.get<ModifierGroup[]>(`${BASE}/groups`),
    create: (body: ModifierGroupInput) => apiClient.post<ModifierGroup>(`${BASE}/groups`, body),
    update: (id: string, body: Partial<ModifierGroupInput>) => apiClient.put<ModifierGroup>(`${BASE}/groups/${id}`, body),
    remove: (id: string) => apiClient.delete<void>(`${BASE}/groups/${id}`),
  },
  options: {
    create: (groupId: string, body: ModifierOptionInput) =>
      apiClient.post<ModifierOption>(`${BASE}/groups/${groupId}/options`, body),
    update: (id: string, body: Partial<ModifierOptionInput>) => apiClient.put<ModifierOption>(`${BASE}/options/${id}`, body),
    remove: (id: string) => apiClient.delete<void>(`${BASE}/options/${id}`),
  },
  product: {
    groups: (productId: string) => apiClient.get<ProductModifierGroup[]>(`${BASE}/products/${productId}/groups`),
    setGroups: (productId: string, groups: ProductModifierBinding[]) =>
      apiClient.put<ProductModifierGroup[]>(`${BASE}/products/${productId}/groups`, { groups }),
    setSoldOut: (productId: string, soldOut: boolean) =>
      apiClient.put<{ soldOut: boolean }>(`${BASE}/products/${productId}/sold-out`, { soldOut }),
  },
};
