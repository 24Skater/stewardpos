import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getErrorMessage } from '@/lib/errors';
import { useRecordInvoicePayment } from '@/hooks/queries';
import type { Invoice, InvoicePaymentMethod } from '@/lib/api';

const METHODS: Array<{ value: InvoicePaymentMethod; label: string }> = [
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'zelle', label: 'Zelle' },
  { value: 'other', label: 'Other' },
];

interface InvoicePaymentFormProps {
  invoiceId: string;
  /** Pre-fills the amount (dollars). */
  balanceDue: number;
  onPaid: (invoice: Invoice) => void;
}

/** Records a payment: the amount is typed in dollars and sent as integer cents; the server refuses over-payment. */
export default function InvoicePaymentForm({ invoiceId, balanceDue, onPaid }: InvoicePaymentFormProps) {
  const [method, setMethod] = useState<InvoicePaymentMethod>('cash');
  const [amount, setAmount] = useState(balanceDue.toFixed(2));
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const record = useRecordInvoicePayment(invoiceId);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountCents = Math.round(Number(amount) * 100);
    if (!Number.isInteger(amountCents) || amountCents < 1) {
      setError('Enter an amount greater than zero');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await record.mutateAsync({
        method,
        amountCents,
        ...(reference.trim() ? { reference: reference.trim() } : {}),
      });
      onPaid(result.invoice);
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'The payment could not be recorded'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor={`pay-method-${invoiceId}`}>Method</Label>
          <select
            id={`pay-method-${invoiceId}`}
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={method}
            onChange={(e) => setMethod(e.target.value as InvoicePaymentMethod)}
          >
            {METHODS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor={`pay-amount-${invoiceId}`}>Amount</Label>
          <Input id={`pay-amount-${invoiceId}`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
      </div>
      <div>
        <Label htmlFor={`pay-ref-${invoiceId}`}>Reference (optional)</Label>
        <Input id={`pay-ref-${invoiceId}`} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={255} />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy}>
        Record payment
      </Button>
    </form>
  );
}
