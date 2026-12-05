import { apiClient } from '../api-client';

/** The shop's own payment types (`backend/src/api/routes/tenderTypes.ts`). */
export type ReferenceMode = 'none' | 'optional' | 'required';

export interface TenderType {
  id: string;
  name: string;
  enabled: boolean;
  sortOrder: number;
  referenceMode: ReferenceMode;
  /** What the reference box is called, for example "Check #". */
  referenceLabel: string | null;
  /** A line shown to the cashier beside the type's button, for example "Send to 555-0100". Not on receipts. */
  cashierNote: string | null;
}

export interface TenderTypeInput {
  name: string;
  enabled: boolean;
  referenceMode: ReferenceMode;
  referenceLabel: string | null;
  cashierNote: string | null;
}

const base = '/api/tender-types';

export const tenderTypesApi = {
  /** Every type, for the admin screen. The register reads the enabled ones from `Settings.tenderTypes`. */
  list: () => apiClient.get<TenderType[]>(base),
  create: (body: TenderTypeInput) => apiClient.post<TenderType>(base, body),
  update: (id: string, body: Partial<TenderTypeInput & { sortOrder: number }>) =>
    apiClient.patch<TenderType>(`${base}/${id}`, body),
  remove: (id: string) => apiClient.delete<null>(`${base}/${id}`),
};
