import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useCreatePurchaseOrder, useSuggestedPurchaseOrders, useVendors } from '@/hooks/queries';
import type { SuggestedPurchaseOrder } from '@/lib/api';
import { getErrorMessage } from '@/lib/errors';

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
/** Vendor id of a group, or a stable key for the one with no vendor. */
const groupKey = (g: SuggestedPurchaseOrder) => g.vendorId ?? 'none';

/**
 * Low-stock variants grouped by the vendor they were last ordered from, reorder quantity up to twice the
 * threshold. A group becomes a draft purchase order; a group with no vendor asks for one first. A variant
 * never ordered before has no known cost, so it is ordered at $0.00 for the buyer to correct on the vendor's quote.
 */
export default function SuggestedOrdersDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { data: groups, isLoading, error } = useSuggestedPurchaseOrders(true);
  const vendors = useVendors();
  const create = useCreatePurchaseOrder();
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);

  const createDraft = async (group: SuggestedPurchaseOrder) => {
    setFailure(null);
    const vendorId = group.vendorId ?? chosen[groupKey(group)];
    if (!vendorId) {
      setFailure('Choose a vendor first');
      return;
    }
    try {
      const po = await create.mutateAsync({
        vendorId,
        lines: group.lines.map((l) => ({
          productId: l.productId,
          variantId: l.variantId,
          qtyOrdered: l.qtyOrdered,
          unitCostCents: l.unitCostCents ?? 0,
        })),
      });
      onCreated(po.id);
    } catch (err: unknown) {
      setFailure(getErrorMessage(err, 'The purchase order could not be created'));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Suggested orders</DialogTitle>
          <DialogDescription>Items at or below their low-stock level, ordered back up to twice that level.</DialogDescription>
        </DialogHeader>
        {isLoading && <p className="text-muted-foreground">Loading suggestions</p>}
        {error && <p role="alert">{getErrorMessage(error, 'The suggestions could not be loaded')}</p>}
        {groups?.length === 0 && <p className="text-muted-foreground">Nothing is low on stock.</p>}
        {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
        <div className="space-y-6">
          {groups?.map((g) => (
            <section key={groupKey(g)} aria-label={g.vendorName ?? 'No vendor yet'} className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium">{g.vendorName ?? 'No vendor yet'}</h3>
                <div className="flex items-center gap-2">
                  {!g.vendorId && (
                    <select
                      aria-label="Vendor for items with none"
                      className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                      value={chosen[groupKey(g)] ?? ''}
                      onChange={(e) => setChosen({ ...chosen, [groupKey(g)]: e.target.value })}
                    >
                      <option value="">Choose a vendor</option>
                      {vendors.data?.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                    </select>
                  )}
                  <Button onClick={() => createDraft(g)} disabled={create.isPending}>Create draft</Button>
                </div>
              </div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead className="text-right">On hand</TableHead>
                    <TableHead className="text-right">Low at</TableHead>
                    <TableHead className="text-right">Order</TableHead>
                    <TableHead className="text-right">Last cost</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {g.lines.map((l) => (
                    <TableRow key={l.variantId}>
                      <TableCell>{l.productName}{l.sku ? ` (${l.sku})` : ''}</TableCell>
                      <TableCell className="text-right tabular-nums">{l.stock}</TableCell>
                      <TableCell className="text-right tabular-nums">{l.threshold}</TableCell>
                      <TableCell className="text-right tabular-nums">{l.qtyOrdered}</TableCell>
                      <TableCell className="text-right tabular-nums">{l.unitCostCents === null ? 'no cost' : money(l.unitCostCents)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
