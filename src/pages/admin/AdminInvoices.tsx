import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import AdminLayout from '@/components/AdminLayout';
import DocumentActions from '@/components/DocumentActions';
import InvoicePaymentForm from '@/components/InvoicePaymentForm';
import { useInvoice, useInvoiceList, useVoidInvoice } from '@/hooks/queries';
import { queryKeys } from '@/hooks/queries/keys';
import { getErrorMessage } from '@/lib/errors';
import type { InvoiceStatus } from '@/lib/api';
import { invoicePaymentLabel } from '@/lib/paymentLabel';

const PAGE_SIZE = 25;
const STATUSES: InvoiceStatus[] = ['draft', 'sent', 'partly_paid', 'paid', 'overdue', 'void'];
const money = (n: number) => `$${n.toFixed(2)}`;
const label = (s: string) => s.replace('_', ' ');

/** One invoice: lines, payments, balance due, record payment, PDF, send, void. */
function InvoiceDetailDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: invoice, isLoading, error } = useInvoice(id);
  const queryClient = useQueryClient();
  const voidInvoice = useVoidInvoice();
  const [voidError, setVoidError] = useState<string | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.invoices.all });
  const canPay = invoice && invoice.status !== 'void' && invoice.status !== 'paid';

  const handleVoid = async () => {
    setVoidError(null);
    try {
      await voidInvoice.mutateAsync(id);
    } catch (err: unknown) {
      setVoidError(getErrorMessage(err, 'The invoice could not be voided'));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{invoice ? `Invoice ${invoice.displayNumber}` : 'Invoice'}</DialogTitle>
          <DialogDescription>
            {invoice ? `${invoice.customerName ?? 'Walk-in'}, due ${invoice.dueDate}` : 'Loading'}
          </DialogDescription>
        </DialogHeader>
        {isLoading && <p className="text-muted-foreground">Loading invoice</p>}
        {error && <p role="alert">{getErrorMessage(error, 'The invoice could not be loaded')}</p>}
        {invoice && (
          <div className="space-y-5">
            <Badge className="capitalize">{label(invoice.status)}</Badge>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Description</TableHead>
                  <TableHead>Qty</TableHead>
                  <TableHead className="text-right">Unit</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invoice.lines.map((line) => (
                  <TableRow key={line.id}>
                    <TableCell>{line.description}</TableCell>
                    <TableCell>{line.quantity}</TableCell>
                    <TableCell className="text-right">{money(line.unitPrice)}</TableCell>
                    <TableCell className="text-right">{money(line.lineTotal)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between"><dt>Subtotal</dt><dd>{money(invoice.subtotal)}</dd></div>
              <div className="flex justify-between"><dt>Tax</dt><dd>{money(invoice.taxTotal)}</dd></div>
              <div className="flex justify-between"><dt>Total</dt><dd>{money(invoice.total)}</dd></div>
              <div className="flex justify-between"><dt>Paid</dt><dd>{money(invoice.paid)}</dd></div>
              <div className="flex justify-between text-base font-bold"><dt>Balance due</dt><dd>{money(invoice.balanceDue)}</dd></div>
            </dl>

            <section aria-label="Payments">
              <h3 className="mb-2 font-medium">Payments</h3>
              {invoice.payments.length === 0 ? (
                <p className="text-sm text-muted-foreground">No payments yet</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {invoice.payments.map((p) => (
                    <li key={p.id} className="flex justify-between">
                      <span className="capitalize">
                        {invoicePaymentLabel(p)}
                        {p.reference ? ` (${p.reference})` : ''}, {new Date(p.createdAt).toLocaleDateString()}
                      </span>
                      <span>{money(p.amount)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {canPay && <InvoicePaymentForm invoiceId={id} balanceDue={invoice.balanceDue} onPaid={refresh} />}

            <DocumentActions kind="invoice" id={id} canSend={invoice.status !== 'void'} onSent={refresh} />

            {invoice.status !== 'void' && (
              <div>
                <Button
                  variant="destructive"
                  onClick={handleVoid}
                  disabled={invoice.payments.length > 0 || voidInvoice.isPending}
                  title={invoice.payments.length > 0 ? 'An invoice with payments cannot be voided' : undefined}
                >
                  Void invoice
                </Button>
                {voidError && <p role="alert" className="mt-2 text-sm text-destructive">{voidError}</p>}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function AdminInvoices() {
  const [status, setStatus] = useState<InvoiceStatus | undefined>(undefined);
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const list = useInvoiceList(status, PAGE_SIZE, offset);
  const total = list.data?.total ?? 0;
  const lastShown = Math.min(offset + PAGE_SIZE, total);

  return (
    <AdminLayout>
      <div className="p-8">
        <h1 className="text-3xl font-bold text-foreground">Invoices</h1>
        <p className="mb-6 text-muted-foreground">Bills for accepted quotes and standalone work, with payments and balance due.</p>

        <div className="mb-4 flex items-center gap-3">
          <label htmlFor="invoice-status" className="text-sm font-medium">Status</label>
          <select
            id="invoice-status"
            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
            value={status ?? ''}
            onChange={(e) => {
              setStatus((e.target.value || undefined) as InvoiceStatus | undefined);
              setOffset(0);
            }}
          >
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>{label(s)}</option>
            ))}
          </select>
        </div>

        <Card>
          <CardContent className="pt-6">
            {list.error && <p role="alert">{getErrorMessage(list.error, 'The invoices could not be loaded')}</p>}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Number</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="text-right">Balance</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.data?.invoices.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">No invoices found</TableCell>
                  </TableRow>
                )}
                {list.data?.invoices.map((inv) => (
                  <TableRow key={inv.id}>
                    <TableCell className="font-mono">{inv.displayNumber}</TableCell>
                    <TableCell>{inv.customerName ?? 'Walk-in'}</TableCell>
                    <TableCell><Badge variant="secondary" className="capitalize">{label(inv.status)}</Badge></TableCell>
                    <TableCell>{inv.dueDate}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(inv.total)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(inv.balanceDue)}</TableCell>
                    <TableCell>
                      <Button variant="ghost" size="sm" onClick={() => setSelectedId(inv.id)} aria-label={`Open ${inv.displayNumber}`}>
                        Open
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="mt-4 flex items-center justify-between">
              <p className="text-sm text-muted-foreground">
                {total === 0 ? 'No invoices' : `Showing ${offset + 1}-${lastShown} of ${total}`}
              </p>
              <div className="flex gap-2">
                <Button variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous</Button>
                <Button variant="outline" disabled={lastShown >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</Button>
              </div>
            </div>
          </CardContent>
        </Card>
        {selectedId && <InvoiceDetailDialog id={selectedId} onClose={() => setSelectedId(null)} />}
      </div>
    </AdminLayout>
  );
}
