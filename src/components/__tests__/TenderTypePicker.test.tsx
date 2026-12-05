import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import TenderTypePicker, { builtIn, choiceType, customTenderFields, tenderChoiceError, type TenderChoice } from '../TenderTypePicker';
import type { TenderType } from '@/lib/api/tenderTypes';

const ZELLE: TenderType = { id: 'z', name: 'Zelle', enabled: true, sortOrder: 0, referenceMode: 'optional', referenceLabel: 'Confirmation #', cashierNote: 'Send to 555-0100' };
const CHECK: TenderType = { id: 'c', name: 'Check', enabled: true, sortOrder: 1, referenceMode: 'required', referenceLabel: null, cashierNote: null };
const NONE: TenderType = { id: 'n', name: 'Gift', enabled: true, sortOrder: 2, referenceMode: 'none', referenceLabel: null, cashierNote: null };
const METHODS = [{ value: 'cash', label: 'Cash' }, { value: 'other', label: 'Other' }];

function Harness({ onChoice }: { onChoice: (c: TenderChoice, ref: string) => void }) {
  const [choice, setChoice] = useState<TenderChoice>(builtIn('cash'));
  const [reference, setReference] = useState('');
  onChoice(choice, reference);
  return <TenderTypePicker idPrefix="t" methods={METHODS} types={[ZELLE, CHECK, NONE]} choice={choice} onChoose={setChoice} reference={reference} onReferenceChange={setReference} />;
}

describe('TenderTypePicker', () => {
  it('shows built-ins then types, each type note, and a reference box only for a type that takes one', () => {
    render(<Harness onChoice={vi.fn()} />);
    const labels = screen.getAllByRole('button').map((b) => b.textContent);
    expect(labels).toEqual(['Cash', 'Other', 'Zelle', 'Check', 'Gift']);
    expect(screen.getByText('Send to 555-0100')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('pay-custom-z'));
    expect(screen.getByLabelText('Confirmation # (optional)')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('pay-custom-c'));
    expect(screen.getByLabelText('Reference')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('pay-custom-n'));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('never holds a type id with a built-in method, or custom without a type id, and clears the reference on every change', () => {
    const seen: Array<[TenderChoice, string]> = [];
    render(<Harness onChoice={(c, r) => seen.push([c, r])} />);
    fireEvent.click(screen.getByTestId('pay-custom-z'));
    fireEvent.change(screen.getByLabelText('Confirmation # (optional)'), { target: { value: 'ZL' } });
    fireEvent.click(screen.getByTestId('pay-method-other'));
    fireEvent.click(screen.getByTestId('pay-custom-z'));
    expect(screen.getByLabelText('Confirmation # (optional)')).toHaveValue('');
    for (const [choice] of seen) expect(choice.method === 'custom').toBe(choice.typeId !== null);
  });
});

describe('choice helpers', () => {
  it('resolves the type of a custom choice only, and refuses a vanished type or a missing required reference', () => {
    expect(choiceType(builtIn('cash'), [ZELLE])).toBeUndefined();
    expect(choiceType({ method: 'custom', typeId: 'z' }, [ZELLE])).toBe(ZELLE);
    expect(tenderChoiceError(builtIn('cash'), [], '')).toBeNull();
    expect(tenderChoiceError({ method: 'custom', typeId: 'gone' }, [ZELLE], 'x')).toMatch(/not available/);
    expect(tenderChoiceError({ method: 'custom', typeId: 'c' }, [CHECK], ' ')).toBe('Enter a reference for Check');
    expect(tenderChoiceError({ method: 'custom', typeId: 'c' }, [CHECK], '1')).toBeNull();
  });

  it('sends a trimmed reference only for a type that takes one', () => {
    expect(customTenderFields(ZELLE, ' a ')).toEqual({ method: 'custom', tenderTypeId: 'z', reference: 'a' });
    expect(customTenderFields(NONE, 'a')).toEqual({ method: 'custom', tenderTypeId: 'n' });
    expect(customTenderFields(ZELLE, '  ')).toEqual({ method: 'custom', tenderTypeId: 'z' });
  });
});
