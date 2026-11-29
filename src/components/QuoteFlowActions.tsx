import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import DocumentActions from '@/components/DocumentActions';
import { useInvoiceFromQuote } from '@/hooks/queries';
import { getErrorMessage } from '@/lib/errors';

interface QuoteFlowActionsProps {
  quote: { id: string; status: string; items: Array<{ serviceId?: string }> };
  /** After Send, or after a conversion (the quote moves to accepted): reload it. */
  onChanged: () => void;
}

const CONVERTIBLE = ['draft', 'sent', 'accepted'];

/**
 * PDF, send, and the two ways a quote is paid: later, as an invoice (with an optional deposit to
 * collect), or now, at the register, where the server prices the cart again.
 */
export default function QuoteFlowActions({ quote, onChanged }: QuoteFlowActionsProps) {
  const navigate = useNavigate();
  const fromQuote = useInvoiceFromQuote();
  const [deposit, setDeposit] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ number: string; depositDue: number } | null>(null);

  const hasServiceLines = quote.items.some((i) => i.serviceId);
  const canConvert = CONVERTIBLE.includes(quote.status);
  // Orders carry products only; a service line has to be billed on an invoice.
  const canPayNow = quote.status === 'accepted' && !hasServiceLines && quote.items.length > 0;

  const convert = async () => {
    setError(null);
    const depositCents = deposit.trim() ? Math.round(Number(deposit) * 100) : undefined;
    if (depositCents !== undefined && (!Number.isInteger(depositCents) || depositCents < 1)) {
      setError('Enter a deposit greater than zero, or leave it empty');
      return;
    }
    try {
      const result = await fromQuote.mutateAsync({ quoteId: quote.id, ...(depositCents ? { depositCents } : {}) });
      setCreated({ number: result.invoice.displayNumber, depositDue: result.depositDue });
      onChanged();
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'The quote could not be converted'));
    }
  };

  return (
    <div className="space-y-4">
      <DocumentActions kind="quote" id={quote.id} canSend={CONVERTIBLE.includes(quote.status)} onSent={onChanged} />

      {canConvert && (
        <div className="space-y-2 rounded-lg border p-4">
          <p className="text-sm font-medium">Bill later</p>
          <Label htmlFor="quote-deposit">Deposit to request (optional)</Label>
          <Input id="quote-deposit" inputMode="decimal" placeholder="0.00" value={deposit} onChange={(e) => setDeposit(e.target.value)} />
          <Button onClick={convert} disabled={fromQuote.isPending}>
            Convert to invoice
          </Button>
          <p className="text-xs text-muted-foreground">Accepts the quote. A deposit is a request; nothing is recorded until a payment is.</p>
        </div>
      )}

      {created && (
        <p role="status" className="text-sm">
          Invoice {created.number} created.
          {created.depositDue > 0 ? ` Deposit due: $${created.depositDue.toFixed(2)}.` : ''}{' '}
          <Link className="underline" to="/admin/invoices">View invoices</Link>
        </p>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

      {canPayNow && (
        <div className="space-y-2 rounded-lg border p-4">
          <p className="text-sm font-medium">Pay now</p>
          <Button onClick={() => navigate('/pos', { state: { quoteId: quote.id } })}>Pay now at the register</Button>
          <p className="text-xs text-muted-foreground">Opens the register with these items, priced again by the server.</p>
        </div>
      )}
      {quote.status === 'accepted' && hasServiceLines && (
        <p className="text-xs text-muted-foreground">Quotes with service lines are billed by invoice, not at the register.</p>
      )}
    </div>
  );
}
