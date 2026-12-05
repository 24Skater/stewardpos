import { apiClient } from '../api-client';
import type { Quote, QuoteStatus } from './types';

/** `emailStatus` says whether the email actually went out; the status becomes `sent` only when it did. */
export type WithEmailStatus<T> = T & { emailStatus: string; emailDetail?: string };

/**
 * A quote line as the API accepts it: what is sold and how many. Prices, tax and totals are always
 * computed by the server from the catalog, so there is nowhere to send them. A line has a
 * `serviceId` or a `productId`; `description` is optional display text (defaults to the name).
 */
export interface QuoteItemInput {
  serviceId?: string;
  productId?: string;
  variantId?: string;
  modifierOptionIds?: string[];
  notes?: string;
  description?: string;
  quantity: number;
}

export interface CreateQuoteRequest {
  customerId?: string;
  items: QuoteItemInput[];
  notes?: string;
  status?: QuoteStatus;
  expiresAt?: number;
}

export type UpdateQuoteRequest = Partial<CreateQuoteRequest>;

/**
 * Quote endpoints (`backend/src/api/routes/quotes.ts`).
 *
 * The Quotes/Services surface is deferred (D2) — these exist so the pages have a
 * real contract to bind to when that work resumes.
 */
export const quotesApi = {
  list: () => apiClient.get<Quote[]>('/api/quotes'),
  get: (id: string) => apiClient.get<Quote>(`/api/quotes/${id}`),
  listByCustomer: (customerId: string) =>
    apiClient.get<Quote[]>(`/api/quotes/customer/${customerId}`),
  create: (body: CreateQuoteRequest) => apiClient.post<Quote>('/api/quotes', body),
  update: (id: string, body: UpdateQuoteRequest) =>
    apiClient.put<Quote>(`/api/quotes/${id}`, body),
  setStatus: (id: string, status: QuoteStatus) =>
    apiClient.put<Quote>(`/api/quotes/${id}/status`, { status }),
  remove: (id: string) => apiClient.delete<void>(`/api/quotes/${id}`),
  /** Email the quote to the customer (`services.write`). */
  send: (id: string) => apiClient.post<WithEmailStatus<Quote>>(`/api/quotes/${id}/send`),
  pdfUrl: (id: string) => `/api/quotes/${id}/pdf`,
  downloadPdf: (id: string) => apiClient.getBlob(`/api/quotes/${id}/pdf`),
};
