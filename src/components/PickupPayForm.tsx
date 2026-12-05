import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { pickupApi, type Order, type PickupPayment } from '@/lib/api';
import { ApiClientError } from '@/lib/api-client';
import { getErrorMessage } from '@/lib/errors';
import TenderTypePicker, { customTenderFields, tenderReferenceError, useEnabledTenderTypes } from '@/components/TenderTypePicker';

const CARD_POLL_MS = 2000;
const CARD_POLL_LIMIT = 45;

const METHODS: Array<{ value: PickupPayment['method']; label: string }> = [
  { value: 'cash', label: 'Cash' },
  { value: 'store_credit', label: 'Store credit' },
  { value: 'gift_card', label: 'Gift card' },
  { value: 'other', label: 'Other' },
];

interface PickupPayFormProps {
  order: Order;
  onPaid: (order: Order) => void;
  /** Card is offered only when this register has a terminal. */
  cardAvailable?: boolean;
}

/**
 * Tender for an order that arrived unpaid. The amount is the order's own total, shown and sent as is;
 * there is nowhere to change a price, and the server refuses a tender that does not match its figure.
 */
export default function PickupPayForm({ order, onPaid, cardAvailable = false }: PickupPayFormProps) {
  const [method, setMethod] = useState<PickupPayment['method']>('cash');
  const [reference, setReference] = useState('');
  const [tendered, setTendered] = useState(order.total.toFixed(2));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tenderTypes = useEnabledTenderTypes();
  const [typeId, setTypeId] = useState<string | null>(null);
  const type = tenderTypes.find((t) => t.id === typeId);
  const needsReference = !type && method !== 'cash' && method !== 'card';
  const methods = cardAvailable ? [{ value: 'card' as const, label: 'Card' }, ...METHODS] : METHODS;
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  /** A charge already waiting on the reader (double tap, retry) answers 409 CARD_PENDING with its attempt: resume it. */
  const startOrResume = async (): Promise<string> => {
    try {
      return (await pickupApi.cardCharge(order.id)).attemptId;
    } catch (err: unknown) {
      const body = err instanceof ApiClientError ? (err.body as { code?: string; data?: { attemptId?: string } } | undefined) : undefined;
      if (body?.code === 'CARD_PENDING' && body.data?.attemptId) return body.data.attemptId;
      throw err;
    }
  };

  /** Charge the reader, then ask the server to settle until it says approved, declined or we give up. */
  const payByCard = async () => {
    const attemptId = await startOrResume();
    for (let i = 0; i < CARD_POLL_LIMIT && mounted.current; i += 1) {
      await new Promise((r) => setTimeout(r, CARD_POLL_MS));
      try {
        return await pickupApi.pay(order.id, { payments: [{ method: 'card', amount: order.total }], attemptId });
      } catch (err: unknown) {
        const stillWaiting = err instanceof ApiClientError && (err.body as { code?: string } | undefined)?.code === 'CARD_PENDING';
        if (!stillWaiting) throw err;
      }
    }
    throw new Error('The reader did not answer. Check it, then try again.');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cash = Number(tendered);
    if (!type && method === 'card') {
      setBusy(true);
      setError(null);
      try {
        const paid = await payByCard();
        if (mounted.current) onPaid(paid);
      } catch (err: unknown) {
        if (mounted.current) setError(getErrorMessage(err, 'The card payment could not be completed'));
      } finally {
        if (mounted.current) setBusy(false);
      }
      return;
    }
    if (!type && method === 'cash' && (!Number.isFinite(cash) || cash < order.total)) {
      setError('Cash handed over must cover the total');
      return;
    }
    if (needsReference && !reference.trim()) {
      setError('Enter the code or confirmation for this tender');
      return;
    }
    const referenceError = tenderReferenceError(type, reference);
    if (referenceError) {
      setError(referenceError);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const paid = await pickupApi.pay(order.id, {
        payments: [type
          ? { ...customTenderFields(type, reference), amount: order.total }
          : { method, amount: order.total, ...(needsReference ? { reference: reference.trim() } : {}) }],
        ...(!type && method === 'cash' ? { cashTendered: cash } : {}),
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
            value={type ? '' : method}
            onChange={(e) => {
              setMethod(e.target.value as PickupPayment['method']);
              setTypeId(null);
            }}
          >
            {type && <option value="" disabled>{type.name}</option>}
            {methods.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
        {type ? null : method === 'card' ? (
          <p className="self-end text-sm text-muted-foreground">The customer pays on the card reader.</p>
        ) : method === 'cash' ? (
          <div>
            <Label htmlFor={`pickup-cash-${order.id}`}>Cash handed over</Label>
            <Input id={`pickup-cash-${order.id}`} inputMode="decimal" value={tendered} onChange={(e) => setTendered(e.target.value)} />
          </div>
        ) : (
          <div>
            <Label htmlFor={`pickup-ref-${order.id}`}>{method === 'other' ? 'Confirmation' : 'Code'}</Label>
            <Input id={`pickup-ref-${order.id}`} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={128} />
          </div>
        )}
      </div>
      <TenderTypePicker idPrefix={`pickup-${order.id}`} types={tenderTypes} selectedId={typeId} onSelect={setTypeId} reference={reference} onReferenceChange={setReference} />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy}>
        {!type && method === 'card' ? (busy ? 'Waiting for the reader' : 'Charge card') : 'Take payment'}
      </Button>
    </form>
  );
}
