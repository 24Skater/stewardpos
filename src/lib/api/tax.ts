import { apiClient } from '../api-client';

export type TaxClassKind = 'taxable' | 'exempt' | 'rates';

export interface TaxJurisdiction {
  id: string;
  name: string;
}

/** `rateBps` is basis points: 8.25% is 825. */
export interface TaxRate {
  id: string;
  jurisdictionId: string;
  name: string;
  rateBps: number;
  active: boolean;
}

export interface TaxClass {
  id: string;
  name: string;
  kind: TaxClassKind;
  rateIds: string[];
}

export type TaxRateInput = Omit<TaxRate, 'id'>;
export type TaxClassInput = Omit<TaxClass, 'id'>;

/** Tax setup (`backend/src/api/routes/tax.ts`). */
export const taxApi = {
  jurisdictions: {
    list: () => apiClient.get<TaxJurisdiction[]>('/api/admin/tax/jurisdictions'),
    create: (name: string) => apiClient.post<TaxJurisdiction>('/api/admin/tax/jurisdictions', { name }),
    update: (id: string, name: string) =>
      apiClient.put<TaxJurisdiction>(`/api/admin/tax/jurisdictions/${id}`, { name }),
    remove: (id: string) => apiClient.delete<void>(`/api/admin/tax/jurisdictions/${id}`),
  },
  rates: {
    list: () => apiClient.get<TaxRate[]>('/api/admin/tax/rates'),
    create: (body: TaxRateInput) => apiClient.post<TaxRate>('/api/admin/tax/rates', body),
    update: (id: string, body: Partial<TaxRateInput>) =>
      apiClient.put<TaxRate>(`/api/admin/tax/rates/${id}`, body),
    remove: (id: string) => apiClient.delete<void>(`/api/admin/tax/rates/${id}`),
  },
  classes: {
    list: () => apiClient.get<TaxClass[]>('/api/admin/tax/classes'),
    create: (body: TaxClassInput) => apiClient.post<TaxClass>('/api/admin/tax/classes', body),
    update: (id: string, body: Partial<TaxClassInput>) =>
      apiClient.put<TaxClass>(`/api/admin/tax/classes/${id}`, body),
    remove: (id: string) => apiClient.delete<void>(`/api/admin/tax/classes/${id}`),
  },
};
