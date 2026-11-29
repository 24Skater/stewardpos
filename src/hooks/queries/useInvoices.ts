import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { invoicesApi } from '@/lib/api';
import type { FromQuoteRequest, InvoicePaymentRequest, InvoiceStatus } from '@/lib/api';
import { queryKeys } from './keys';

/** One page of invoices, newest number first; `status` undefined means all. */
export function useInvoiceList(status: InvoiceStatus | undefined, limit: number, offset: number) {
  return useQuery({
    queryKey: queryKeys.invoices.list(status ?? 'all', limit, offset),
    queryFn: () => invoicesApi.list({ status, limit, offset }),
  });
}

/** Lines, payments and balance due, fetched once an invoice is picked. */
export function useInvoice(id: string | null) {
  return useQuery({
    queryKey: queryKeys.invoices.detail(id ?? ''),
    queryFn: () => invoicesApi.get(id as string),
    enabled: Boolean(id),
  });
}

function useInvalidateInvoices() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: queryKeys.invoices.all });
}

export function useRecordInvoicePayment(id: string) {
  const invalidate = useInvalidateInvoices();
  return useMutation({
    mutationFn: (body: InvoicePaymentRequest) => invoicesApi.recordPayment(id, body),
    onSuccess: invalidate,
  });
}

export function useVoidInvoice() {
  const invalidate = useInvalidateInvoices();
  return useMutation({ mutationFn: (id: string) => invoicesApi.void(id), onSuccess: invalidate });
}

export function useInvoiceFromQuote() {
  const invalidate = useInvalidateInvoices();
  return useMutation({ mutationFn: (body: FromQuoteRequest) => invoicesApi.fromQuote(body), onSuccess: invalidate });
}
