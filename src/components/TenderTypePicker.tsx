import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useSettings } from '@/hooks/queries';
import type { TenderType } from '@/lib/api/tenderTypes';

/** The shop's enabled payment types, as the settings the register already loads carry them. */
export function useEnabledTenderTypes(): TenderType[] {
  return useSettings().data?.tenderTypes ?? [];
}

/** What a form checks before sending a payment in one of the shop's own types; null when it is fine. */
export function tenderReferenceError(type: TenderType | undefined, reference: string): string | null {
  if (type?.referenceMode === 'required' && !reference.trim()) return `Enter ${type.referenceLabel || 'a reference'} for ${type.name}`;
  return null;
}

/** The request fields for a payment in one of the shop's own types. */
export function customTenderFields(type: TenderType, reference: string): { method: 'custom'; tenderTypeId: string; reference?: string } {
  const text = reference.trim();
  return { method: 'custom', tenderTypeId: type.id, ...(type.referenceMode !== 'none' && text ? { reference: text } : {}) };
}

interface TenderTypePickerProps {
  idPrefix: string;
  types: TenderType[];
  selectedId: string | null;
  /** The chosen type's id, or null when the cashier taps the chosen one again. */
  onSelect: (id: string | null) => void;
  reference: string;
  onReferenceChange: (value: string) => void;
}

/** Buttons for the shop's own payment types, and the reference box the chosen one asks for, as at the register. */
export default function TenderTypePicker({ idPrefix, types, selectedId, onSelect, reference, onReferenceChange }: TenderTypePickerProps) {
  if (types.length === 0) return null;
  const chosen = types.find((type) => type.id === selectedId);
  return (
    <div className="space-y-2">
      <div role="group" aria-label="Payment types" className="flex flex-wrap gap-2">
        {types.map((type) => (
          <Button
            key={type.id}
            type="button"
            size="sm"
            data-testid={`pay-custom-${type.id}`}
            variant={type.id === selectedId ? 'default' : 'outline'}
            aria-pressed={type.id === selectedId}
            onClick={() => onSelect(type.id === selectedId ? null : type.id)}
          >
            {type.name}
          </Button>
        ))}
      </div>
      {chosen && chosen.referenceMode !== 'none' && (
        <div>
          <Label htmlFor={`${idPrefix}-tender-ref`}>
            {chosen.referenceLabel || 'Reference'}
            {chosen.referenceMode === 'optional' ? ' (optional)' : ''}
          </Label>
          <Input id={`${idPrefix}-tender-ref`} value={reference} onChange={(e) => onReferenceChange(e.target.value)} maxLength={64} />
        </div>
      )}
    </div>
  );
}
