import type { InvoicePayment } from '@/lib/api/invoices';

/** What a payment is called in a list: the shop's type name, "Zelle" for the older built-in, else the method. */
export function invoicePaymentLabel(p: Pick<InvoicePayment, 'method' | 'tenderName'>): string {
  if (p.method === 'custom') return p.tenderName || 'Payment';
  return p.method === 'zelle' ? 'Zelle' : p.method;
}
