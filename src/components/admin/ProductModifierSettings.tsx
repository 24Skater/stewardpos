import { useCallback, useEffect, useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { modifiersApi, type ModifierGroup, type ProductModifierBinding, type ProductModifierGroup } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { getErrorMessage } from '@/lib/errors';

interface Props {
  productId: string;
  initialSoldOut: boolean;
}

/** The binding as stored: an effective value equal to the group default is not an override. */
function bindingOf(bound: ProductModifierGroup, group: ModifierGroup | undefined): ProductModifierBinding {
  return {
    groupId: bound.groupId,
    sortOrder: bound.sortOrder,
    overrideMin: bound.minSelections !== group?.defaultMinSelections ? bound.minSelections : null,
    overrideMax: bound.maxSelections !== group?.defaultMaxSelections ? bound.maxSelections : null,
    overrideIsRequired: bound.isRequired !== group?.defaultIsRequired ? bound.isRequired : null,
  };
}

/**
 * Which modifier groups a product sells, and its sold-out flag. Each change saves on its own,
 * since these live on separate endpoints from the product itself.
 * shortcut: per-product min/max overrides are kept but only editable through the API.
 */
export default function ProductModifierSettings({ productId, initialSoldOut }: Props) {
  const [groups, setGroups] = useState<ModifierGroup[]>([]);
  const [bound, setBound] = useState<ProductModifierGroup[]>([]);
  const [soldOut, setSoldOut] = useState(initialSoldOut);
  const { toast } = useToast();

  const fail = useCallback(
    (error: unknown, fallback: string) =>
      toast({ title: 'Error', description: getErrorMessage(error, fallback), variant: 'destructive' }),
    [toast]
  );

  useEffect(() => {
    let stale = false;
    Promise.all([modifiersApi.groups.list(), modifiersApi.product.groups(productId)])
      .then(([all, mine]) => {
        if (stale) return;
        setGroups(all);
        setBound(mine);
      })
      .catch((error: unknown) => !stale && fail(error, 'Failed to load modifier groups'));
    return () => {
      stale = true;
    };
  }, [productId, fail]);

  const toggleGroup = async (groupId: string, on: boolean) => {
    const kept = bound.filter((b) => b.groupId !== groupId).map((b) => bindingOf(b, groups.find((g) => g.id === b.groupId)));
    const next: ProductModifierBinding[] = on
      ? [...kept, { groupId, sortOrder: kept.length, overrideMin: null, overrideMax: null, overrideIsRequired: null }]
      : kept;
    try {
      setBound(await modifiersApi.product.setGroups(productId, next));
    } catch (error: unknown) {
      fail(error, 'Failed to update modifier groups');
    }
  };

  const toggleSoldOut = async (next: boolean) => {
    try {
      await modifiersApi.product.setSoldOut(productId, next);
      setSoldOut(next);
    } catch (error: unknown) {
      fail(error, 'Failed to update sold-out status');
    }
  };

  return (
    <div className="space-y-3 border-t pt-4">
      <div className="flex items-center justify-between">
        <Label htmlFor={`sold-out-${productId}`}>Sold out</Label>
        <Switch id={`sold-out-${productId}`} checked={soldOut} onCheckedChange={(v) => void toggleSoldOut(v)} />
      </div>
      {groups.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Modifier groups</legend>
          {groups.map((g) => (
            <div key={g.id} className="flex items-center gap-2">
              <Checkbox
                id={`modgroup-${g.id}`}
                checked={bound.some((b) => b.groupId === g.id)}
                onCheckedChange={(v) => void toggleGroup(g.id, v === true)}
              />
              <Label htmlFor={`modgroup-${g.id}`}>{g.name}</Label>
            </div>
          ))}
        </fieldset>
      )}
    </div>
  );
}
