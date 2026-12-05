import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useSettings } from '@/hooks/queries';
import type { TenderType } from '@/lib/api/tenderTypes';

/** The shop's enabled payment types, as the settings the register already loads carry them. */
export function useEnabledTenderTypes(): TenderType[] {
  return useSettings().data?.tenderTypes ?? [];
}

/**
 * What a form is paying with: one built-in method, or one of the shop's own types (method 'custom' and its id).
 * The two never mix: `typeId` is set exactly when `method` is 'custom'.
 */
export interface TenderChoice {
  method: string;
  typeId: string | null;
}

export const builtIn = (method: string): TenderChoice => ({ method, typeId: null });

/** The payment type behind a choice; undefined for a built-in, or for a type the shop has switched off since. */
export function choiceType(choice: TenderChoice, types: TenderType[]): TenderType | undefined {
  return choice.method === 'custom' ? types.find((type) => type.id === choice.typeId) : undefined;
}

/** What a form checks before sending; null when the choice is sound and its reference is there. */
export function tenderChoiceError(choice: TenderChoice, types: TenderType[], reference: string): string | null {
  if (choice.method !== 'custom') return null;
  const type = choiceType(choice, types);
  if (!type) return 'That payment type is not available. Choose another.';
  if (type.referenceMode === 'required' && !reference.trim()) return `Enter ${type.referenceLabel || 'a reference'} for ${type.name}`;
  return null;
}

/** The request fields for a payment in one of the shop's own types. */
export function customTenderFields(type: TenderType, reference: string): { method: 'custom'; tenderTypeId: string; reference?: string } {
  const text = reference.trim();
  return { method: 'custom', tenderTypeId: type.id, ...(type.referenceMode !== 'none' && text ? { reference: text } : {}) };
}

interface TenderTypePickerProps {
  idPrefix: string;
  /** The built-in methods this form allows, shown first. */
  methods: Array<{ value: string; label: string }>;
  types: TenderType[];
  choice: TenderChoice;
  onChoose: (choice: TenderChoice) => void;
  reference: string;
  onReferenceChange: (value: string) => void;
}

/**
 * One row of buttons, as at the register: the built-in methods, then the shop's payment types with their cashier
 * notes, and the reference box the chosen type asks for. Exactly one choice at a time; changing it clears the reference.
 */
export default function TenderTypePicker({ idPrefix, methods, types, choice, onChoose, reference, onReferenceChange }: TenderTypePickerProps) {
  const chosen = choiceType(choice, types);
  const choose = (next: TenderChoice) => {
    onReferenceChange('');
    onChoose(next);
  };
  return (
    <div className="space-y-2">
      <div role="group" aria-label="Payment method" className="flex flex-wrap items-start gap-2">
        {methods.map((m) => (
          <Button
            key={m.value}
            type="button"
            size="sm"
            data-testid={`pay-method-${m.value}`}
            variant={choice.method === m.value ? 'default' : 'outline'}
            aria-pressed={choice.method === m.value}
            onClick={() => choose(builtIn(m.value))}
          >
            {m.label}
          </Button>
        ))}
        {types.map((type) => (
          <div key={type.id} className="flex max-w-[12rem] flex-col items-start gap-0.5">
            <Button
              type="button"
              size="sm"
              data-testid={`pay-custom-${type.id}`}
              variant={type.id === choice.typeId ? 'default' : 'outline'}
              aria-pressed={type.id === choice.typeId}
              onClick={() => choose({ method: 'custom', typeId: type.id })}
            >
              {type.name}
            </Button>
            {type.cashierNote && <span className="text-xs text-muted-foreground">{type.cashierNote}</span>}
          </div>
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
