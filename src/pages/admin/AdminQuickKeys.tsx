import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import AdminLayout from '@/components/AdminLayout';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useProducts, useQuickKeyGrid, useRegisters, useSaveQuickKeys } from '@/hooks/queries';
import { useToast } from '@/hooks/use-toast';
import { getErrorMessage } from '@/lib/errors';

const STORE_WIDE = '';
const selectClass = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm';

/** Returns a new list with the item at `from` moved to `to`; out-of-range moves change nothing. */
function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** Edit the favorites grid, store-wide or for one register (which then uses its own keys instead). */
export default function AdminQuickKeys() {
  const { toast } = useToast();
  const [scope, setScope] = useState(STORE_WIDE);
  const [productIds, setProductIds] = useState<string[]>([]);
  const registerId = scope === STORE_WIDE ? null : scope;

  const { data: products = [] } = useProducts();
  const { data: registers = [] } = useRegisters();
  const grid = useQuickKeyGrid(registerId);
  const save = useSaveQuickKeys();

  useEffect(() => {
    if (grid.data) setProductIds([...grid.data].sort((a, b) => a.position - b.position).map((k) => k.productId));
  }, [grid.data]);

  const nameOf = (id: string) => products.find((p) => p.id === id)?.name ?? 'Removed product';
  const addable = products.filter((p) => !productIds.includes(p.id));

  const handleSave = async () => {
    try {
      await save.mutateAsync({ registerId, productIds });
      toast({ title: 'Quick keys saved' });
    } catch (error: unknown) {
      toast({ title: 'Could not save quick keys', description: getErrorMessage(error), variant: 'destructive' });
    }
  };

  return (
    <AdminLayout>
      <div className="p-8 max-w-2xl">
        <h1 className="text-3xl font-bold text-foreground">Quick keys</h1>
        <p className="text-muted-foreground mb-6">The favorites grid on the register, in the order shown here.</p>

        <Card>
          <CardHeader>
            <CardTitle>Grid</CardTitle>
            <CardDescription>A register with its own keys ignores the store-wide grid.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label htmlFor="quick-keys-scope">Applies to</Label>
              <select id="quick-keys-scope" className={selectClass} value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value={STORE_WIDE}>Every register without its own keys</option>
                {registers.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.displayCode})
                  </option>
                ))}
              </select>
            </div>

            <ol className="space-y-2" aria-label="Quick keys in order">
              {productIds.map((id, index) => (
                <li key={id} className="flex items-center gap-2 rounded-md border border-border px-3 py-2">
                  <span className="flex-1 truncate">{nameOf(id)}</span>
                  <Button type="button" size="icon" variant="ghost" aria-label={`Move ${nameOf(id)} up`} disabled={index === 0} onClick={() => setProductIds(moveItem(productIds, index, index - 1))}>
                    <ArrowUp className="w-4 h-4" aria-hidden="true" />
                  </Button>
                  <Button type="button" size="icon" variant="ghost" aria-label={`Move ${nameOf(id)} down`} disabled={index === productIds.length - 1} onClick={() => setProductIds(moveItem(productIds, index, index + 1))}>
                    <ArrowDown className="w-4 h-4" aria-hidden="true" />
                  </Button>
                  <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${nameOf(id)}`} onClick={() => setProductIds(productIds.filter((p) => p !== id))}>
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </Button>
                </li>
              ))}
              {productIds.length === 0 && <li className="text-sm text-muted-foreground">No quick keys yet.</li>}
            </ol>

            <div>
              <Label htmlFor="quick-keys-add">Add a product</Label>
              <select
                id="quick-keys-add"
                className={selectClass}
                value=""
                onChange={(e) => e.target.value && setProductIds([...productIds, e.target.value])}
              >
                <option value="">Choose a product</option>
                {addable.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <Button type="button" onClick={handleSave} disabled={save.isPending || grid.isPending}>
              Save quick keys
            </Button>
          </CardContent>
        </Card>
      </div>
    </AdminLayout>
  );
}
