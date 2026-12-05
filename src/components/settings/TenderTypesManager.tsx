import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { tenderTypesApi } from '@/lib/api';
import type { ReferenceMode, TenderType, TenderTypeInput } from '@/lib/api';
import { queryKeys } from '@/hooks/queries/keys';
import { getErrorMessage } from '@/lib/errors';

const SELECT_CLASS = 'h-10 rounded-md border border-input bg-background px-3 text-sm';
const MODES: Array<{ value: ReferenceMode; label: string }> = [
  { value: 'none', label: 'No reference' },
  { value: 'optional', label: 'Reference optional' },
  { value: 'required', label: 'Reference required' },
];
const BLANK: TenderTypeInput = { name: '', enabled: true, referenceMode: 'none', referenceLabel: null, cashierNote: null };

type Patch = Partial<TenderTypeInput & { sortOrder: number }>;

interface FieldsProps {
  value: TenderTypeInput;
  onChange: (next: TenderTypeInput) => void;
  idPrefix: string;
  nameLabel: string;
}

/** The name, reference rule and reference label, shared by the add form and each row. */
function Fields({ value, onChange, idPrefix, nameLabel }: FieldsProps) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-name`} className="text-xs">{nameLabel}</Label>
        <Input id={`${idPrefix}-name`} value={value.name} maxLength={40} onChange={(e) => onChange({ ...value, name: e.target.value })} />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-mode`} className="text-xs">Reference</Label>
        <select
          id={`${idPrefix}-mode`}
          className={SELECT_CLASS}
          value={value.referenceMode}
          onChange={(e) => onChange({ ...value, referenceMode: e.target.value as ReferenceMode })}
        >
          {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-note`} className="text-xs">Note shown to the cashier</Label>
        <Input
          id={`${idPrefix}-note`}
          value={value.cashierNote ?? ''}
          maxLength={80}
          placeholder="e.g. Send to 555-0100"
          onChange={(e) => onChange({ ...value, cashierNote: e.target.value })}
        />
      </div>
      {value.referenceMode !== 'none' && (
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-label`} className="text-xs">Reference label</Label>
          <Input
            id={`${idPrefix}-label`}
            value={value.referenceLabel ?? ''}
            maxLength={40}
            placeholder="Confirmation #"
            onChange={(e) => onChange({ ...value, referenceLabel: e.target.value })}
          />
        </div>
      )}
    </div>
  );
}

interface RowProps {
  type: TenderType;
  isFirst: boolean;
  isLast: boolean;
  onSave: (id: string, body: Patch) => void;
  onMove: (id: string, direction: -1 | 1) => void;
  onDelete: (id: string) => void;
  busy: boolean;
}

function TenderTypeRow({ type, isFirst, isLast, onSave, onMove, onDelete, busy }: RowProps) {
  const [draft, setDraft] = useState<TenderTypeInput>({
    name: type.name,
    enabled: type.enabled,
    referenceMode: type.referenceMode,
    referenceLabel: type.referenceLabel,
    cashierNote: type.cashierNote,
  });
  const changed =
    draft.name.trim() !== type.name ||
    draft.referenceMode !== type.referenceMode ||
    (draft.referenceLabel?.trim() || null) !== type.referenceLabel ||
    (draft.cashierNote?.trim() || null) !== type.cashierNote;

  return (
    <li className="flex flex-wrap items-end justify-between gap-3 rounded-md border p-3" data-testid={`tender-type-${type.id}`}>
      <Fields value={draft} onChange={setDraft} idPrefix={`tender-${type.id}`} nameLabel="Name" />
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          disabled={!changed || !draft.name.trim() || busy}
          onClick={() =>
            onSave(type.id, {
              name: draft.name,
              referenceMode: draft.referenceMode,
              referenceLabel: draft.referenceMode === 'none' ? null : draft.referenceLabel,
              cashierNote: draft.cashierNote?.trim() || null,
            })
          }
        >
          Save
        </Button>
        <Switch
          aria-label={`${type.name} enabled`}
          checked={type.enabled}
          disabled={busy}
          onCheckedChange={(enabled) => onSave(type.id, { enabled })}
        />
        <Button size="icon" variant="outline" aria-label={`Move ${type.name} up`} disabled={isFirst || busy} onClick={() => onMove(type.id, -1)}>
          <ArrowUp className="h-4 w-4" />
        </Button>
        <Button size="icon" variant="outline" aria-label={`Move ${type.name} down`} disabled={isLast || busy} onClick={() => onMove(type.id, 1)}>
          <ArrowDown className="h-4 w-4" />
        </Button>
        <Button size="icon" variant="outline" aria-label={`Delete ${type.name}`} disabled={busy} onClick={() => onDelete(type.id)}>
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    </li>
  );
}

/**
 * The shop's own payment types (Venmo, Cash App, checks): add, rename, reorder, switch on or off, and say whether
 * the cashier is asked for a reference. A type a sale has used cannot be deleted; the server says so and the
 * type can be switched off instead.
 */
export default function TenderTypesManager() {
  const client = useQueryClient();
  const types = useQuery({ queryKey: queryKeys.tenderTypes.all, queryFn: () => tenderTypesApi.list() });
  const [adding, setAdding] = useState<TenderTypeInput>(BLANK);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setError(null);
    // The register reads the enabled types from the settings payload.
    await Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.tenderTypes.all }),
      client.invalidateQueries({ queryKey: queryKeys.settings.all }),
    ]);
  };
  const fail = (e: unknown) => setError(getErrorMessage(e));

  const create = useMutation({
    mutationFn: () =>
      tenderTypesApi.create({
        ...adding,
        name: adding.name.trim(),
        referenceLabel: adding.referenceMode === 'none' ? null : adding.referenceLabel?.trim() || null,
        cashierNote: adding.cashierNote?.trim() || null,
      }),
    onSuccess: async () => {
      setAdding(BLANK);
      await refresh();
    },
    onError: fail,
  });
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Patch }) => tenderTypesApi.update(id, body),
    onSuccess: refresh,
    onError: fail,
  });
  const remove = useMutation({ mutationFn: (id: string) => tenderTypesApi.remove(id), onSuccess: refresh, onError: fail });
  const move = useMutation({
    // The list arrives sorted, so a neighbour is the adjacent row; position, not the stored number, decides the swap.
    mutationFn: async ({ id, direction }: { id: string; direction: -1 | 1 }) => {
      const list = types.data ?? [];
      const at = list.findIndex((t) => t.id === id);
      const other = list[at + direction];
      if (at < 0 || !other) return;
      await tenderTypesApi.update(id, { sortOrder: at + direction });
      await tenderTypesApi.update(other.id, { sortOrder: at });
    },
    onSuccess: refresh,
    onError: fail,
  });

  const list = types.data ?? [];
  const busy = update.isPending || remove.isPending || move.isPending;

  return (
    <div className="space-y-4" data-testid="tender-types">
      <div>
        <h3 className="text-sm font-medium">Other payment types</h3>
        <p className="text-sm text-muted-foreground">
          Payment types the register offers after Cash and Card, in this order. Ask for a reference such as a confirmation or check number.
        </p>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {types.isError && <p role="alert" className="text-sm text-destructive">{getErrorMessage(types.error)}</p>}
      <ul className="space-y-2">
        {list.map((type, index) => (
          <TenderTypeRow
            key={`${type.id}-${type.name}-${type.referenceMode}-${type.referenceLabel ?? ''}-${type.cashierNote ?? ''}`}
            type={type}
            isFirst={index === 0}
            isLast={index === list.length - 1}
            busy={busy}
            onSave={(id, body) => update.mutate({ id, body })}
            onMove={(id, direction) => move.mutate({ id, direction })}
            onDelete={(id) => remove.mutate(id)}
          />
        ))}
        {!types.isLoading && list.length === 0 && <li className="text-sm text-muted-foreground">No payment types yet.</li>}
      </ul>
      <form
        className="flex flex-wrap items-end gap-2 border-t pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Fields value={adding} onChange={setAdding} idPrefix="tender-new" nameLabel="New payment type" />
        <Button type="submit" disabled={!adding.name.trim() || create.isPending}>Add</Button>
      </form>
    </div>
  );
}
