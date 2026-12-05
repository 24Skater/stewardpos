import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import InvoicePaymentForm from '@/components/InvoicePaymentForm';
import { invoicesApi, parseInvoiceNumber } from '@/lib/api';
import type { Invoice } from '@/lib/api';
import { getErrorMessage } from '@/lib/errors';

const money = (n: number) => `$${n.toFixed(2)}`;

/**
 * Take a payment against an invoice at the counter, found by number (INV-000123 or 123). The
 * request carries this device's register headers, so cash lands in the open drawer's expected cash.
 */
export default function InvoiceCounterPayment() {
  const [input, setInput] = useState('');
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);

  const find = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setReceipt(null);
    setInvoice(null);
    const number = parseInvoiceNumber(input);
    if (number === null) {
      setError('Enter an invoice number like INV-000123 or 123');
      return;
    }
    try {
      const page = await invoicesApi.list({ number, limit: 1 });
      if (page.invoices.length === 0) setError(`No invoice ${input.trim()} found`);
      else setInvoice(page.invoices[0]);
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'The invoice could not be looked up'));
    }
  };

  const payable = invoice && invoice.status !== 'void' && invoice.status !== 'paid';

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="text-lg">Pay an invoice</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={find} className="flex items-end gap-3">
          <div className="flex-1">
            <Label htmlFor="invoice-number">Invoice number</Label>
            <Input id="invoice-number" placeholder="INV-000123" value={input} onChange={(e) => setInput(e.target.value)} />
          </div>
          <Button type="submit">Find invoice</Button>
        </form>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {receipt && <p role="status" className="text-sm">{receipt}</p>}
        {invoice && (
          <div className="space-y-3">
            <p className="font-medium">
              {invoice.displayNumber}, {invoice.customerName ?? 'Walk-in'} ({invoice.status.replace('_', ' ')})
            </p>
            <p className="text-sm">Total {money(invoice.total)}, balance due {money(invoice.balanceDue)}</p>
            {payable ? (
              <>
                <InvoicePaymentForm
                  key={`${invoice.id}-${invoice.paid}`}
                  invoiceId={invoice.id}
                  balanceDue={invoice.balanceDue}
                  onPaid={(updated) => {
                    setInvoice(updated);
                    setReceipt(`Payment recorded on ${updated.displayNumber}. Balance due ${money(updated.balanceDue)}.`);
                  }}
                />
                <p className="text-xs text-muted-foreground">Cash is counted in this register's open drawer.</p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">This invoice takes no payment.</p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
