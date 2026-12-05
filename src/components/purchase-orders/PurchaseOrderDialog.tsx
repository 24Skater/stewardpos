import { useState } from 'react';
import { Download, Mail } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { usePurchaseOrder, usePurchaseOrderAction, useReceivePurchaseOrder } from '@/hooks/queries';
import { purchaseOrdersApi } from '@/lib/api';
import type { PurchaseOrderAction, PurchaseOrderLine, PurchaseOrderStatus } from '@/lib/api';
import { getErrorMessage } from '@/lib/errors';

export const money = (n: number) => `$${n.toFixed(2)}`;
export const statusLabel = (s: string) => s.replace('_', ' ');

const CAN_SEND: PurchaseOrderStatus[] = ['draft'];
const CAN_CANCEL: PurchaseOrderStatus[] = ['draft', 'sent'];
const CAN_CLOSE: PurchaseOrderStatus[] = ['sent', 'partly_received', 'received'];
const CAN_RECEIVE: PurchaseOrderStatus[] = ['sent', 'partly_received'];

const lineName = (l: PurchaseOrderLine) => `${l.productName ?? 'Unknown product'}${l.sku ? ` (${l.sku})` : ''}`;

function emailMessage(status: string, detail?: string): string {
  if (status === 'sent') return 'The purchase order was emailed to the vendor.';
  if (status === 'logged') return 'Email is not configured (written to the server log only); nothing was sent.';
  if (status === 'suppressed') return 'The purchase order email template is switched off; nothing was sent.';
  if (status === 'failed' && detail) return `${detail}; nothing was sent.`;
  return `The email was not sent (${status.replace(/_/g, ' ')}).`;
}

/** One purchase order: lines, send, cancel, close, receive, PDF and email to the vendor. */
export default function PurchaseOrderDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: po, isLoading, error } = usePurchaseOrder(id);
  const action = usePurchaseOrderAction();
  const receive = useReceivePurchaseOrder();
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);

  const run = async (fn: () => Promise<string | void>, failure: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await fn();
      if (text) setMessage({ text, isError: false });
    } catch (err: unknown) {
      setMessage({ text: getErrorMessage(err, failure), isError: true });
    } finally {
      setBusy(false);
    }
  };

  const transition = (a: PurchaseOrderAction) =>
    run(async () => {
      await action.mutateAsync({ id, action: a });
    }, `The purchase order could not be ${a === 'send' ? 'sent' : a === 'cancel' ? 'cancelled' : 'closed'}`);

  const download = () =>
    run(async () => {
      const url = URL.createObjectURL(await purchaseOrdersApi.downloadPdf(id));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${po?.displayNumber ?? 'purchase-order'}.pdf`;
      link.click();
      URL.revokeObjectURL(url);
    }, 'The PDF could not be downloaded');

  const email = () => run(async () => { const r = await purchaseOrdersApi.email(id); return emailMessage(r.emailStatus, r.emailDetail); }, 'The email could not be sent');

  const submitReceive = () => {
    const lines = Object.entries(qtys)
      .map(([lineId, value]) => ({ lineId, qty: Number(value) }))
      .filter((l) => Number.isInteger(l.qty) && l.qty > 0);
    if (lines.length === 0) {
      setMessage({ text: 'Enter a quantity for at least one line', isError: true });
      return;
    }
    void run(async () => {
      await receive.mutateAsync({ id, lines });
      setQtys({});
      return 'Stock received.';
    }, 'The delivery could not be received');
  };

  const canReceive = po && CAN_RECEIVE.includes(po.status);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{po ? `Purchase order ${po.displayNumber}` : 'Purchase order'}</DialogTitle>
          <DialogDescription>
            {po ? `${po.vendorName}${po.expectedAt ? `, expected ${po.expectedAt}` : ''}` : 'Loading'}
          </DialogDescription>
        </DialogHeader>
        {isLoading && <p className="text-muted-foreground">Loading purchase order</p>}
        {error && <p role="alert">{getErrorMessage(error, 'The purchase order could not be loaded')}</p>}
        {po && (
          <div className="space-y-5">
            <Badge className="capitalize">{statusLabel(po.status)}</Badge>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead className="text-right">Ordered</TableHead>
                  <TableHead className="text-right">Received</TableHead>
                  <TableHead className="text-right">Unit cost</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  {canReceive && <TableHead className="text-right">Receive now</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {po.lines.map((l) => (
                  <TableRow key={l.id}>
                    <TableCell>{lineName(l)}</TableCell>
                    <TableCell className="text-right tabular-nums">{l.qtyOrdered}</TableCell>
                    <TableCell className="text-right tabular-nums">{l.qtyReceived}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(l.unitCost)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(l.lineTotal)}</TableCell>
                    {canReceive && (
                      <TableCell className="text-right">
                        <Input
                          type="number"
                          min={0}
                          max={l.qtyOrdered - l.qtyReceived}
                          className="ml-auto w-20"
                          aria-label={`Receive quantity for ${lineName(l)}`}
                          value={qtys[l.id] ?? ''}
                          onChange={(e) => setQtys({ ...qtys, [l.id]: e.target.value })}
                        />
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="text-right text-base font-bold">Total {money(po.total)}</p>
            {po.notes && <p className="text-sm text-muted-foreground">{po.notes}</p>}

            <div className="flex flex-wrap gap-2">
              {canReceive && <Button onClick={submitReceive} disabled={busy}>Receive stock</Button>}
              {CAN_SEND.includes(po.status) && <Button onClick={() => transition('send')} disabled={busy}>Mark as sent</Button>}
              {CAN_CLOSE.includes(po.status) && <Button variant="outline" onClick={() => transition('close')} disabled={busy}>Close order</Button>}
              {CAN_CANCEL.includes(po.status) && <Button variant="destructive" onClick={() => transition('cancel')} disabled={busy}>Cancel order</Button>}
              <Button variant="outline" onClick={download} disabled={busy}>
                <Download className="mr-2 h-4 w-4" />
                Download PDF
              </Button>
              {po.status !== 'cancelled' && (
                <Button variant="outline" onClick={email} disabled={busy}>
                  <Mail className="mr-2 h-4 w-4" />
                  Email vendor
                </Button>
              )}
            </div>
            {message && (
              <p role={message.isError ? 'alert' : 'status'} className="text-sm">
                {message.text}
              </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
