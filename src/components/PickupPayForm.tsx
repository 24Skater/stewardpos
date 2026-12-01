import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { pickupApi, type Order, type PickupPayment } from '@/lib/api';
import { getErrorMessage } from '@/lib/errors';

const METHODS: Array<{ value: PickupPayment['method']; label: string }> = [
  { value: 'cash', label: 'Cash' },
  { value: 'zelle', label: 'Zelle' },
  { value: 'store_credit', label: 'Store credit' },
  { value: 'gift_card', label: 'Gift card' },
  { value: 'other', label: 'Other' },
];

interface PickupPayFormProps {
  order: Order;
  onPaid: (order: Order) => void;
}

/**
 * Tender for an order that arrived unpaid. The amount is the order's own total, shown and sent as is;
 * there is nowhere to change a price, and the server refuses a tender that does not match its figure.
 */
export default function PickupPayForm({ order, onPaid }: PickupPayFormProps) {
  const [method, setMethod] = useState<PickupPayment['method']>('cash');
  const [reference, setReference] = useState('');
  const [tendered, setTendered] = useState(order.total.toFixed(2));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const needsReference = method !== 'cash';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cash = Number(tendered);
    if (method === 'cash' && (!Number.isFinite(cash) || cash < order.total)) {
      setError('Cash handed over must cover the total');
      return;
    }
    if (needsReference && !reference.trim()) {
      setError('Enter the code or confirmation for this tender');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const paid = await pickupApi.pay(order.id, {
        payments: [{ method, amount: order.total, ...(needsReference ? { reference: reference.trim() } : {}) }],
        ...(method === 'cash' ? { cashTendered: cash } : {}),
      });
      onPaid(paid);
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'The payment could not be recorded'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3 rounded-md border p-3" aria-label={`Take payment for order ${order.pickupCode ?? order.id}`}>
      <p className="text-sm font-medium">Amount due ${order.total.toFixed(2)}</p>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor={`pickup-method-${order.id}`}>Method</Label>
          <select
            id={`pickup-method-${order.id}`}
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={method}
            onChange={(e) => setMethod(e.target.value as PickupPayment['method'])}
          >
            {METHODS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
        {method === 'cash' ? (
          <div>
            <Label htmlFor={`pickup-cash-${order.id}`}>Cash handed over</Label>
            <Input id={`pickup-cash-${order.id}`} inputMode="decimal" value={tendered} onChange={(e) => setTendered(e.target.value)} />
          </div>
        ) : (
          <div>
            <Label htmlFor={`pickup-ref-${order.id}`}>{method === 'zelle' || method === 'other' ? 'Confirmation' : 'Code'}</Label>
            <Input id={`pickup-ref-${order.id}`} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={128} />
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy}>
        Take payment
      </Button>
    </form>
  );
}
