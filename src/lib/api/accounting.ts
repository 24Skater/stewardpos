import { apiClient } from '../api-client';
import { qs } from './qs';

/** Accounting endpoints (`backend/src/api/routes/accounting.ts`, mounted under /api/admin/accounting). */
export type JournalSourceKind =
  | 'revenue' | 'discount' | 'tip' | 'gift_card_sold' | 'donation' | 'tax' | 'tax_included'
  | 'tender' | 'invoice_payment' | 'refund' | 'refund_adjustment';

export interface AccountMapping {
  id: string;
  sourceKind: JournalSourceKind;
  /** Category, tax rate name or tender; null is the default for the whole kind. */
  sourceId: string | null;
  accountRef: string;
}

export interface AccountMappingInput {
  sourceKind: JournalSourceKind;
  sourceId: string | null;
  accountRef: string;
}

export interface UnmappedSource {
  sourceKind: JournalSourceKind;
  sourceId: string | null;
  label: string;
  /** Cents moved through this source in the range. */
  cents: number;
}

export interface JournalLine extends UnmappedSource {
  side: 'debit' | 'credit';
  accountRef: string | null;
}

export interface DailySummary {
  date: string;
  lines: JournalLine[];
  debitCents: number;
  creditCents: number;
}

export interface JournalRange {
  /** `YYYY-MM-DD`, in the store's time zone. At most 366 days from `from` to `to`. */
  from: string;
  to: string;
}

/** `csv` is the generic journal; the others import straight into QuickBooks Online, QuickBooks Desktop and Xero. */
export type JournalFormat = 'csv' | 'qbo' | 'iif' | 'xero';

export type QboEnvironment = 'sandbox' | 'production';

export interface QboStatus {
  /** The address to add to the Intuit app's Redirect URIs. */
  redirectUri: string;
  clientId: string | null;
  /** The secret itself never comes back. */
  secretSaved: boolean;
  environment: QboEnvironment;
  connected: boolean;
  realmId: string | null;
}

export interface QboCredentialsInput {
  clientId: string;
  /** Blank keeps the saved secret. */
  clientSecret?: string;
  environment: QboEnvironment;
}

const base = '/api/admin/accounting';

export const accountingApi = {
  mappings: () => apiClient.get<AccountMapping[]>(`${base}/mappings`),
  saveMapping: (body: AccountMappingInput) => apiClient.put<AccountMapping>(`${base}/mappings`, body),
  deleteMapping: (id: string) => apiClient.delete<null>(`${base}/mappings/${id}`),
  summary: (range: JournalRange) =>
    apiClient.get<{ days: DailySummary[]; unmapped: UnmappedSource[] }>(`${base}/summary${qs(range)}`),
  qboStatus: () => apiClient.get<QboStatus>(`${base}/qbo/status`),
  qboSaveCredentials: (body: QboCredentialsInput) => apiClient.put<QboStatus>(`${base}/qbo/credentials`, body),
  qboConnect: () => apiClient.post<{ authorizeUrl: string }>(`${base}/qbo/connect`, {}),
  qboTest: () => apiClient.post<{ ok: boolean; message: string }>(`${base}/qbo/test`, {}),
  qboDisconnect: () => apiClient.delete<null>(`${base}/qbo`),
  journalCsv: (range: JournalRange, campaigns = false) =>
    apiClient.getBlob(`${base}/journal.csv${qs({ ...range, campaigns: campaigns ? '1' : undefined })}`),
  journalFile: (format: JournalFormat, range: JournalRange, campaigns = false) =>
    apiClient.getBlob(`${base}/journal.${format}${qs({ ...range, campaigns: campaigns ? '1' : undefined })}`),
};
