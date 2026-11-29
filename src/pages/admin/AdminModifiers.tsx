import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { modifiersApi, type ModifierGroup } from '@/lib/api';
import { Trash2 } from 'lucide-react';
import AdminLayout from '@/components/AdminLayout';
import { useToast } from '@/hooks/use-toast';
import { getErrorMessage } from '@/lib/errors';

const blankOption = { name: '', price: '' };

function rulesText(g: ModifierGroup): string {
  const max = g.defaultMaxSelections == null ? 'any number' : `up to ${g.defaultMaxSelections}`;
  return `${g.defaultIsRequired ? 'Required' : 'Optional'}, minimum ${g.defaultMinSelections}, ${max}`;
}

export default function AdminModifiers() {
  const [groups, setGroups] = useState<ModifierGroup[]>([]);
  const [name, setName] = useState('');
  const [min, setMin] = useState('0');
  const [max, setMax] = useState('');
  const [required, setRequired] = useState(false);
  const [newOptions, setNewOptions] = useState<Record<string, typeof blankOption>>({});
  const { toast } = useToast();

  const fail = useCallback(
    (error: unknown, fallback: string) =>
      toast({ title: 'Error', description: getErrorMessage(error, fallback), variant: 'destructive' }),
    [toast]
  );

  const load = useCallback(async () => {
    try {
      setGroups(await modifiersApi.groups.list());
    } catch (error: unknown) {
      fail(error, 'Failed to load modifier groups');
    }
  }, [fail]);

  useEffect(() => {
    void load();
  }, [load]);

  /** One place for the try/reload/toast that every write shares. */
  const run = async (action: () => Promise<unknown>, failure: string) => {
    try {
      await action();
      await load();
    } catch (error: unknown) {
      fail(error, failure);
    }
  };

  const addGroup = () => {
    if (!name.trim()) return;
    void run(async () => {
      await modifiersApi.groups.create({
        name: name.trim(),
        defaultMinSelections: Math.max(0, Math.floor(Number(min) || 0)),
        defaultMaxSelections: max.trim() ? Math.max(1, Math.floor(Number(max) || 1)) : null,
        defaultIsRequired: required,
      });
      setName('');
      setMin('0');
      setMax('');
      setRequired(false);
    }, 'Failed to add group');
  };

  const addOption = (groupId: string) => {
    const draft = newOptions[groupId] ?? blankOption;
    const priceDelta = draft.price.trim() ? Number(draft.price) : 0;
    if (!draft.name.trim() || !Number.isFinite(priceDelta)) {
      toast({ title: 'An option needs a name and a valid price', variant: 'destructive' });
      return;
    }
    void run(async () => {
      await modifiersApi.options.create(groupId, {
        name: draft.name.trim(),
        priceDelta,
        sortOrder: 0,
        isDefault: false,
        soldOut: false,
      });
      setNewOptions((prev) => ({ ...prev, [groupId]: blankOption }));
    }, 'Failed to add option');
  };

  const confirmRemove = (what: string, action: () => Promise<unknown>) => {
    if (!confirm(`Delete this ${what}?`)) return;
    void run(action, `Failed to delete ${what}`);
  };

  return (
    <AdminLayout>
      <div className="p-8 space-y-6">
        <div>
          <h1 className="text-3xl font-bold text-foreground">Modifiers</h1>
          <p className="text-muted-foreground">
            Option groups such as milk or size. Attach a group to a product in Inventory.
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>New group</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap items-end gap-3">
            <div className="grid gap-1">
              <Label htmlFor="group-name">Group name</Label>
              <Input id="group-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="group-min">Minimum choices</Label>
              <Input id="group-min" type="number" min="0" value={min} onChange={(e) => setMin(e.target.value)} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="group-max">Maximum choices</Label>
              <Input
                id="group-max"
                type="number"
                min="1"
                placeholder="No limit"
                value={max}
                onChange={(e) => setMax(e.target.value)}
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={required} onCheckedChange={(v) => setRequired(v === true)} aria-label="Required" />
              Required
            </label>
            <Button onClick={addGroup}>Add group</Button>
          </CardContent>
        </Card>

        {groups.length === 0 && <p className="text-muted-foreground">No modifier groups yet.</p>}

        {groups.map((g) => {
          const draft = newOptions[g.id] ?? blankOption;
          return (
            <Card key={g.id}>
              <CardHeader className="flex flex-row items-start justify-between">
                <div>
                  <CardTitle>{g.name}</CardTitle>
                  <CardDescription>{rulesText(g)}</CardDescription>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Delete group ${g.name}`}
                  onClick={() => confirmRemove('group', () => modifiersApi.groups.remove(g.id))}
                >
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              </CardHeader>
              <CardContent className="space-y-3">
                {g.options.map((o) => (
                  <div key={o.id} className="flex flex-wrap items-center gap-4">
                    <span className="min-w-32 font-medium">{o.name}</span>
                    <span className="text-sm text-muted-foreground">
                      {o.priceDelta < 0 ? '-' : '+'}${Math.abs(o.priceDelta).toFixed(2)}
                    </span>
                    {o.isDefault && <Badge variant="secondary">Default</Badge>}
                    <label className="flex items-center gap-2 text-sm">
                      <Switch
                        checked={o.soldOut}
                        aria-label={`Sold out: ${o.name}`}
                        onCheckedChange={(v) =>
                          void run(() => modifiersApi.options.update(o.id, { soldOut: v }), 'Failed to update option')
                        }
                      />
                      Sold out
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={o.isDefault}
                        aria-label={`Default: ${o.name}`}
                        onCheckedChange={(v) =>
                          void run(() => modifiersApi.options.update(o.id, { isDefault: v === true }), 'Failed to update option')
                        }
                      />
                      Default
                    </label>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Delete option ${o.name}`}
                      onClick={() => confirmRemove('option', () => modifiersApi.options.remove(o.id))}
                    >
                      <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                  </div>
                ))}
                <div className="flex flex-wrap items-end gap-3 border-t pt-3">
                  <div className="grid gap-1">
                    <Label htmlFor={`opt-name-${g.id}`}>Option name</Label>
                    <Input
                      id={`opt-name-${g.id}`}
                      value={draft.name}
                      onChange={(e) => setNewOptions((p) => ({ ...p, [g.id]: { ...draft, name: e.target.value } }))}
                    />
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor={`opt-price-${g.id}`}>Price change ($)</Label>
                    <Input
                      id={`opt-price-${g.id}`}
                      type="number"
                      step="0.01"
                      value={draft.price}
                      onChange={(e) => setNewOptions((p) => ({ ...p, [g.id]: { ...draft, price: e.target.value } }))}
                    />
                  </div>
                  <Button onClick={() => addOption(g.id)}>Add option</Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </AdminLayout>
  );
}
