import { useState } from 'react';
import type { FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import AdminLayout from '@/components/AdminLayout';
import {
  useEnrol,
  useMembershipPlans,
  usePaySubscription,
  useSavePlan,
  useSubscriptionAction,
  useSubscriptions,
} from '@/hooks/queries';
import { queryKeys } from '@/hooks/queries/keys';
import { customersApi } from '@/lib/api';
import type { MembershipPaymentMethod, MembershipPlan, PlanInterval, Subscription } from '@/lib/api';
import { getErrorMessage } from '@/lib/errors';

const INTERVALS: PlanInterval[] = ['month', 'quarter', 'year'];
const METHODS: MembershipPaymentMethod[] = ['cash', 'card', 'zelle', 'other'];
const SELECT_CLASS = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm';
const money = (dollars: number) => `$${dollars.toFixed(2)}`;
const label = (value: string) => value.replace('_', ' ');

/** `null` is a new plan; a plan is an edit. */
function PlanDialog({ plan, onClose }: { plan: MembershipPlan | null; onClose: () => void }) {
  const save = useSavePlan();
  const [name, setName] = useState(plan?.name ?? '');
  const [price, setPrice] = useState(plan ? String(plan.price) : '');
  const [interval, setInterval] = useState<PlanInterval>(plan?.interval ?? 'month');
  const [active, setActive] = useState(plan?.active ?? true);
  const [failure, setFailure] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFailure(null);
    const priceCents = Math.round(Number(price) * 100);
    if (!Number.isSafeInteger(priceCents) || priceCents < 1) {
      setFailure('Enter a price greater than zero');
      return;
    }
    try {
      await save.mutateAsync({ id: plan?.id, body: { name: name.trim(), priceCents, interval, active } });
      onClose();
    } catch (err: unknown) {
      setFailure(getErrorMessage(err, 'The plan could not be saved'));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{plan ? 'Edit plan' : 'New plan'}</DialogTitle>
          <DialogDescription>A new price applies from each member&apos;s next renewal.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="plan-name">Name</Label>
            <Input id="plan-name" required value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="plan-price">Price</Label>
            <Input id="plan-price" inputMode="decimal" required value={price} onChange={(e) => setPrice(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="plan-interval">Billed every</Label>
            <select id="plan-interval" className={SELECT_CLASS} value={interval} onChange={(e) => setInterval(e.target.value as PlanInterval)}>
              {INTERVALS.map((i) => <option key={i} value={i}>{i}</option>)}
            </select>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            Open to new members
          </label>
          {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
          <Button type="submit" disabled={save.isPending}>Save plan</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EnrolDialog({ plans, onClose }: { plans: MembershipPlan[]; onClose: () => void }) {
  const enrol = useEnrol();
  const customers = useQuery({ queryKey: queryKeys.customers.all, queryFn: () => customersApi.list() });
  const open = plans.filter((p) => p.active);
  const [customerId, setCustomerId] = useState('');
  const [planId, setPlanId] = useState(open[0]?.id ?? '');
  const [failure, setFailure] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFailure(null);
    try {
      await enrol.mutateAsync({ customerId, planId });
      onClose();
    } catch (err: unknown) {
      setFailure(getErrorMessage(err, 'The member could not be enrolled'));
    }
  };

  return (
    <Dialog open onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Enrol a member</DialogTitle>
          <DialogDescription>The first period is invoiced right away.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="enrol-customer">Customer</Label>
            <select id="enrol-customer" required className={SELECT_CLASS} value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
              <option value="">Choose a customer</option>
              {customers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="enrol-plan">Plan</Label>
            <select id="enrol-plan" required className={SELECT_CLASS} value={planId} onChange={(e) => setPlanId(e.target.value)}>
              {open.map((p) => <option key={p.id} value={p.id}>{`${p.name} (${money(p.price)} per ${p.interval})`}</option>)}
            </select>
          </div>
          {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
          <Button type="submit" disabled={enrol.isPending}>Enrol member</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PayDialog({ subscription, onClose }: { subscription: Subscription; onClose: () => void }) {
  const pay = usePaySubscription();
  const [method, setMethod] = useState<MembershipPaymentMethod>('cash');
  const [failure, setFailure] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFailure(null);
    try {
      await pay.mutateAsync({ id: subscription.id, body: { method } });
      onClose();
    } catch (err: unknown) {
      setFailure(getErrorMessage(err, 'The payment could not be recorded'));
    }
  };

  return (
    <Dialog open onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Record payment</DialogTitle>
          <DialogDescription>{`Pays the open renewal invoice for ${subscription.customerName} in full.`}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="pay-method">Paid by</Label>
            <select id="pay-method" className={SELECT_CLASS} value={method} onChange={(e) => setMethod(e.target.value as MembershipPaymentMethod)}>
              {METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
          <Button type="submit" disabled={pay.isPending}>Record payment</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SubscriptionRow({ sub, onPay }: { sub: Subscription; onPay: (sub: Subscription) => void }) {
  const act = useSubscriptionAction();
  const [failure, setFailure] = useState<string | null>(null);
  const run = async (action: 'pause' | 'resume' | 'cancel') => {
    setFailure(null);
    try {
      await act.mutateAsync({ id: sub.id, action });
    } catch (err: unknown) {
      setFailure(getErrorMessage(err, 'That could not be done'));
    }
  };
  const canPay = sub.latestInvoiceId !== null && !sub.latestInvoicePaid && sub.status !== 'cancelled';

  return (
    <TableRow>
      <TableCell className="font-medium">{sub.customerName}</TableCell>
      <TableCell>{`${sub.planName} (${money(sub.price)})`}</TableCell>
      <TableCell><Badge variant={sub.status === 'past_due' ? 'destructive' : 'secondary'} className="capitalize">{label(sub.status)}</Badge></TableCell>
      <TableCell>{sub.status === 'cancelled' ? '' : sub.nextRenewalAt}</TableCell>
      <TableCell className="space-x-1 whitespace-nowrap">
        {canPay && <Button size="sm" variant="outline" onClick={() => onPay(sub)} aria-label={`Record payment for ${sub.customerName}`}>Record payment</Button>}
        {sub.status === 'active' && <Button size="sm" variant="ghost" onClick={() => run('pause')} aria-label={`Pause ${sub.customerName}`}>Pause</Button>}
        {sub.status === 'paused' && <Button size="sm" variant="ghost" onClick={() => run('resume')} aria-label={`Resume ${sub.customerName}`}>Resume</Button>}
        {sub.status !== 'cancelled' && <Button size="sm" variant="ghost" onClick={() => run('cancel')} aria-label={`Cancel ${sub.customerName}`}>Cancel</Button>}
        {failure && <span role="alert" className="text-sm text-destructive">{failure}</span>}
      </TableCell>
    </TableRow>
  );
}

export default function AdminMemberships() {
  const plans = useMembershipPlans();
  const subscriptions = useSubscriptions();
  const [editing, setEditing] = useState<MembershipPlan | null | undefined>(undefined);
  const [enrolling, setEnrolling] = useState(false);
  const [paying, setPaying] = useState<Subscription | null>(null);

  return (
    <AdminLayout>
      <div className="space-y-8 p-8">
        <div>
          <h1 className="text-3xl font-bold text-foreground">Memberships</h1>
          <p className="text-muted-foreground">Plans, members and their renewal invoices. Members pay by hand; record each payment here.</p>
        </div>

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle>Plans</CardTitle>
            <Button onClick={() => setEditing(null)}>Add plan</Button>
          </CardHeader>
          <CardContent>
            {plans.error && <p role="alert">{getErrorMessage(plans.error, 'The plans could not be loaded')}</p>}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Price</TableHead>
                  <TableHead>Billed</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {plans.data?.length === 0 && (
                  <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No plans yet</TableCell></TableRow>
                )}
                {plans.data?.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="font-medium">{p.name}</TableCell>
                    <TableCell>{money(p.price)}</TableCell>
                    <TableCell>{`every ${p.interval}`}</TableCell>
                    <TableCell>{p.active ? 'Open' : 'Closed'}</TableCell>
                    <TableCell><Button variant="ghost" size="sm" onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`}>Edit</Button></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle>Members</CardTitle>
            <Button onClick={() => setEnrolling(true)} disabled={!plans.data?.some((p) => p.active)}>Enrol member</Button>
          </CardHeader>
          <CardContent>
            {subscriptions.error && <p role="alert">{getErrorMessage(subscriptions.error, 'The members could not be loaded')}</p>}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Customer</TableHead>
                  <TableHead>Plan</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Next renewal</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {subscriptions.data?.length === 0 && (
                  <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No members yet</TableCell></TableRow>
                )}
                {subscriptions.data?.map((s) => <SubscriptionRow key={s.id} sub={s} onPay={setPaying} />)}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        {editing !== undefined && <PlanDialog plan={editing} onClose={() => setEditing(undefined)} />}
        {enrolling && <EnrolDialog plans={plans.data ?? []} onClose={() => setEnrolling(false)} />}
        {paying && <PayDialog subscription={paying} onClose={() => setPaying(null)} />}
      </div>
    </AdminLayout>
  );
}
