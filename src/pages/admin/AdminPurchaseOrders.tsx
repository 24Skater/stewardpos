import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import AdminLayout from '@/components/AdminLayout';
import PurchaseOrderDialog, { statusLabel } from '@/components/purchase-orders/PurchaseOrderDialog';
import SuggestedOrdersDialog from '@/components/purchase-orders/SuggestedOrdersDialog';
import { usePurchaseOrderList } from '@/hooks/queries';
import { getErrorMessage } from '@/lib/errors';
import type { PurchaseOrderStatus } from '@/lib/api';

const PAGE_SIZE = 25;
const STATUSES: PurchaseOrderStatus[] = ['draft', 'sent', 'partly_received', 'received', 'closed', 'cancelled'];

export default function AdminPurchaseOrders() {
  const [status, setStatus] = useState<PurchaseOrderStatus | undefined>(undefined);
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const list = usePurchaseOrderList(status, PAGE_SIZE, offset);
  const total = list.data?.total ?? 0;
  const lastShown = Math.min(offset + PAGE_SIZE, total);

  return (
    <AdminLayout>
      <div className="p-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold text-foreground">Purchase orders</h1>
            <p className="mb-6 text-muted-foreground">Order stock from vendors and receive deliveries into inventory.</p>
          </div>
          <Button onClick={() => setSuggesting(true)}>Suggested orders</Button>
        </div>

        <div className="mb-4 flex items-center gap-3">
          <label htmlFor="po-status" className="text-sm font-medium">Status</label>
          <select
            id="po-status"
            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
            value={status ?? ''}
            onChange={(e) => {
              setStatus((e.target.value || undefined) as PurchaseOrderStatus | undefined);
              setOffset(0);
            }}
          >
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>{statusLabel(s)}</option>
            ))}
          </select>
        </div>

        <Card>
          <CardContent className="pt-6">
            {list.error && <p role="alert">{getErrorMessage(list.error, 'The purchase orders could not be loaded')}</p>}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Number</TableHead>
                  <TableHead>Vendor</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Expected</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.data?.purchaseOrders.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No purchase orders found</TableCell>
                  </TableRow>
                )}
                {list.data?.purchaseOrders.map((po) => (
                  <TableRow key={po.id}>
                    <TableCell className="font-mono">{po.displayNumber}</TableCell>
                    <TableCell>{po.vendorName}</TableCell>
                    <TableCell><Badge variant="secondary" className="capitalize">{statusLabel(po.status)}</Badge></TableCell>
                    <TableCell>{po.expectedAt ?? ''}</TableCell>
                    <TableCell>
                      <Button variant="ghost" size="sm" onClick={() => setSelectedId(po.id)} aria-label={`Open ${po.displayNumber}`}>
                        Open
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="mt-4 flex items-center justify-between">
              <p className="text-sm text-muted-foreground">
                {total === 0 ? 'No purchase orders' : `Showing ${offset + 1}-${lastShown} of ${total}`}
              </p>
              <div className="flex gap-2">
                <Button variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous</Button>
                <Button variant="outline" disabled={lastShown >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</Button>
              </div>
            </div>
          </CardContent>
        </Card>
        {selectedId && <PurchaseOrderDialog id={selectedId} onClose={() => setSelectedId(null)} />}
        {suggesting && (
          <SuggestedOrdersDialog
            onClose={() => setSuggesting(false)}
            onCreated={(id) => {
              setSuggesting(false);
              setSelectedId(id);
            }}
          />
        )}
      </div>
    </AdminLayout>
  );
}
