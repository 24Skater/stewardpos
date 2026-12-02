import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import PickupPayForm from '@/components/PickupPayForm';
import { pickupApi, type FulfillmentStatus, type Order, type PickupMove } from '@/lib/api';
import { getErrorMessage } from '@/lib/errors';

const STATUS_LABEL: Record<FulfillmentStatus, string> = {
  SUBMITTED: 'New',
  CONFIRMED: 'Confirmed',
  READY: 'Ready',
  AWAITING_PICKUP: 'Awaiting pickup',
  PICKED_UP: 'Picked up',
  COMPLETED: 'Completed',
  CANCELED: 'Canceled',
  REFUNDED: 'Refunded',
};

/** The one step a button offers for each state; the server holds the real rules. */
const NEXT_STEPS: Partial<Record<FulfillmentStatus, Array<{ to: PickupMove; label: string }>>> = {
  SUBMITTED: [{ to: 'CONFIRMED', label: 'Confirm' }, { to: 'READY', label: 'Mark ready' }],
  CONFIRMED: [{ to: 'READY', label: 'Mark ready' }],
  READY: [{ to: 'AWAITING_PICKUP', label: 'Awaiting pickup' }],
  PICKED_UP: [{ to: 'COMPLETED', label: 'Complete' }],
};

const money = (n: number) => `$${n.toFixed(2)}`;

/**
 * Counter view of inbound pickup orders. Search by code, name or phone digits. A pickup code is not
 * unique, so a search lists every match and the cashier picks one; nothing is chosen automatically.
 * An unpaid order is paid here through normal tender before it can be handed over.
 */
export default function Pickup() {
  const navigate = useNavigate();
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [orders, setOrders] = useState<Order[]>([]);
  const [payingId, setPayingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [cardAvailable, setCardAvailable] = useState(false);

  useEffect(() => {
    pickupApi.cardTerminal().then((r) => setCardAvailable(r.available), () => setCardAvailable(false));
  }, []);

  const load = useCallback(async (q: string) => {
    setLoading(true);
    setError(null);
    try {
      setOrders(await pickupApi.list(q));
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Pickup orders could not be loaded'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(query);
  }, [load, query]);

  const search = (e: React.FormEvent) => {
    e.preventDefault();
    setPayingId(null);
    setQuery(input.trim());
  };

  const run = async (order: Order, steps: PickupMove[]) => {
    setBusyId(order.id);
    let failure: string | null = null;
    try {
      for (const step of steps) await pickupApi.move(order.id, step);
    } catch (err: unknown) {
      failure = getErrorMessage(err, 'The order could not be updated');
    }
    setBusyId(null);
    await load(query);
    // Set after the reload, which clears the message.
    if (failure) setError(failure);
  };

  const status = (order: Order): FulfillmentStatus => order.fulfillmentStatus ?? 'SUBMITTED';
  const canHandOver = (order: Order) => status(order) === 'READY' || status(order) === 'AWAITING_PICKUP';

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <div className="flex items-center gap-3">
        <Button variant="outline" size="sm" onClick={() => navigate('/pos')}>
          <ArrowLeft className="mr-1 h-4 w-4" />
          Register
        </Button>
        <h1 className="text-xl font-semibold">Pickup</h1>
      </div>

      <form onSubmit={search} className="flex items-end gap-3">
        <div className="flex-1">
          <Label htmlFor="pickup-search">Code, name or phone</Label>
          <Input id="pickup-search" value={input} onChange={(e) => setInput(e.target.value)} placeholder="ABC234, Ada, 555 010 2000" />
        </div>
        <Button type="submit">
          <Search className="mr-1 h-4 w-4" />
          Find
        </Button>
        {query && (
          <Button type="button" variant="outline" onClick={() => { setInput(''); setQuery(''); }}>
            Clear
          </Button>
        )}
      </form>

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!loading && orders.length > 1 && query && (
        <p role="status" className="text-sm text-muted-foreground">
          {orders.length} orders match. Check the name and items before handing one over.
        </p>
      )}
      {!loading && orders.length === 0 && (
        <p className="text-sm text-muted-foreground">{query ? `No open order matches "${query}".` : 'No orders are waiting at the counter.'}</p>
      )}

      {orders.map((order) => (
        <Card key={order.id}>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center justify-between text-base">
              <span>
                <span className="font-mono">{order.pickupCode}</span>, {order.customerName ?? 'Customer'}
              </span>
              <span className="flex items-center gap-2">
                <Badge variant="outline">{STATUS_LABEL[status(order)]}</Badge>
                <Badge variant={order.paid ? 'secondary' : 'destructive'}>{order.paid ? 'Paid' : 'Unpaid'}</Badge>
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm">
              {(order.items ?? []).map((i) => `${i.quantity} x ${i.nameSnapshot}`).join(', ')} ({money(order.total)})
              {order.externalSource ? `, from ${order.externalSource}` : ''}
            </p>
            {order.priceMismatch && (
              <p className="text-sm text-destructive">The sender charged a different amount than our total. Check with a manager.</p>
            )}
            <div className="flex flex-wrap gap-2">
              {(NEXT_STEPS[status(order)] ?? []).map((step) => (
                <Button key={step.to} size="sm" variant="outline" disabled={busyId === order.id} onClick={() => run(order, [step.to])}>
                  {step.label}
                </Button>
              ))}
              {canHandOver(order) && !order.paid && (
                <Button size="sm" onClick={() => setPayingId(payingId === order.id ? null : order.id)}>
                  Take payment
                </Button>
              )}
              {canHandOver(order) && order.paid && (
                <Button size="sm" disabled={busyId === order.id} onClick={() => run(order, ['PICKED_UP', 'COMPLETED'])}>
                  Mark picked up
                </Button>
              )}
            </div>
            {payingId === order.id && !order.paid && (
              <PickupPayForm
                order={order}
                cardAvailable={cardAvailable}
                onPaid={() => {
                  setPayingId(null);
                  void load(query);
                }}
              />
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
