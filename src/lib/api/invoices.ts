import { apiClient } from '../api-client';
import { qs } from './qs';
import type { WithEmailStatus } from './quotes';

export type InvoiceStatus = 'draft' | 'sent' | 'partly_paid' | 'paid' | 'overdue' | 'void';
/** store_credit and gift_card are refused by the server. */
export type InvoicePaymentMethod = 'cash' | 'card' | 'zelle' | 'other' | 'custom';

/** An invoice as the server returns it: money in dollars, like quotes. */
export interface Invoice {
  id: string;
  number: number;
  /** `INV-000123`. */
  displayNumber: string;
  customerId?: string | null;
  customerName?: string | null;
  quoteId?: string | null;
  status: InvoiceStatus;
  issueDate: string;
  dueDate: string;
  subtotal: number;
  taxTotal: number;
  total: number;
  paid: number;
  balanceDue: number;
  notes?: string | null;
  createdAt: number;
}

export interface InvoiceLine {
  id: string;
  serviceId?: string;
  productId?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface InvoicePayment {
  id: string;
  method: InvoicePaymentMethod;
  /** For a 'custom' payment: the shop's payment type and its name when the payment was taken. */
  tenderTypeId?: string | null;
  tenderName?: string | null;
  amount: number;
  reference?: string | null;
  registerId?: string | null;
  createdAt: number;
}

export interface InvoiceDetail extends Invoice {
  lines: InvoiceLine[];
  payments: InvoicePayment[];
}

export interface InvoiceListQuery {
  status?: InvoiceStatus;
  customerId?: string;
  /** The integer shown as INV-000123. */
  number?: number;
  limit?: number;
  offset?: number;
}

export interface InvoicePage {
  invoices: Invoice[];
  total: number;
  hasMore: boolean;
}

export interface FromQuoteRequest {
  quoteId: string;
  /** Integer cents; a request to collect, not a payment. */
  depositCents?: number;
  dueDays?: number;
  dueDate?: string;
  status?: 'draft' | 'sent';
  notes?: string;
}

export interface InvoicePaymentRequest {
  method: InvoicePaymentMethod;
  amountCents: number;
  reference?: string;
  /** The shop's own payment type, for method 'custom'. */
  tenderTypeId?: string;
}

/** Invoices (`backend/src/api/routes/invoices.ts`), `services` read/write. Requests carry cents. */
export const invoicesApi = {
  list: async (query: InvoiceListQuery = {}): Promise<InvoicePage> => {
    const { data, meta } = await apiClient.getList<Invoice[]>(`/api/invoices${qs(query)}`);
    return { invoices: data, total: Number(meta?.total ?? data.length), hasMore: meta?.hasMore === true };
  },
  get: (id: string) => apiClient.get<InvoiceDetail>(`/api/invoices/${id}`),
  fromQuote: (body: FromQuoteRequest) =>
    apiClient.post<{ invoice: InvoiceDetail; depositDue: number }>('/api/invoices/from-quote', body),
  recordPayment: (id: string, body: InvoicePaymentRequest) =>
    apiClient.post<{ invoice: Invoice; payment: InvoicePayment }>(`/api/invoices/${id}/payments`, body),
  void: (id: string) => apiClient.post<Invoice>(`/api/invoices/${id}/void`),
  /** Email the invoice (`services.write`); the status becomes `sent` only when the email went out. */
  send: (id: string) => apiClient.post<WithEmailStatus<InvoiceDetail>>(`/api/invoices/${id}/send`),
  pdfUrl: (id: string) => `/api/invoices/${id}/pdf`,
  downloadPdf: (id: string) => apiClient.getBlob(`/api/invoices/${id}/pdf`),
};

/** `INV-000123` or the bare integer, as typed at the counter; null when it is neither. */
export function parseInvoiceNumber(input: string): number | null {
  const match = /^\s*(?:INV-)?0*(\d{1,9})\s*$/i.exec(input);
  const n = match ? Number(match[1]) : 0;
  return n > 0 ? n : null;
}
