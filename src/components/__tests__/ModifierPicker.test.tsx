import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ModifierPicker from '../ModifierPicker';
import type { ModifierOption, ProductModifierGroup } from '@/lib/api';

/** The option picker: required groups gate Add, max is enforced, sold-out is disabled, defaults start selected. */

function opt(id: string, over: Partial<ModifierOption> = {}): ModifierOption {
  return { id, groupId: 'g', name: id, priceDelta: 0, sortOrder: 0, isDefault: false, soldOut: false, ...over };
}

function group(over: Partial<ProductModifierGroup> & { options: ModifierOption[] }): ProductModifierGroup {
  return { groupId: 'g1', name: 'Milk', sortOrder: 0, minSelections: 0, maxSelections: 1, isRequired: false, ...over };
}

function renderPicker(groups: ProductModifierGroup[]) {
  const onClose = vi.fn();
  const onConfirm = vi.fn();
  render(<ModifierPicker productName="Latte" groups={groups} open onClose={onClose} onConfirm={onConfirm} />);
  return { onClose, onConfirm };
}

const addButton = () => screen.getByRole('button', { name: /add to cart/i });
const optionButton = (name: RegExp | string) => screen.getByRole('button', { name });

describe('ModifierPicker', () => {
  it('blocks Add until a required group has a choice, even when its minimum is 0', () => {
    const { onConfirm } = renderPicker([group({ isRequired: true, options: [opt('Whole'), opt('Oat')] })]);

    expect(screen.getByText('Required, choose 1')).toBeInTheDocument();
    expect(addButton()).toBeDisabled();

    fireEvent.click(optionButton('Oat'));
    expect(addButton()).toBeEnabled();

    fireEvent.click(addButton());
    expect(onConfirm).toHaveBeenCalledWith({
      modifierOptionIds: ['Oat'],
      modifiers: [{ optionId: 'Oat', name: 'Oat', priceDelta: 0 }],
    });
  });

  it('enforces the minimum of a multi-choice group', () => {
    renderPicker([group({ minSelections: 2, maxSelections: 3, options: [opt('A'), opt('B'), opt('C')] })]);

    fireEvent.click(optionButton('A'));
    expect(addButton()).toBeDisabled();
    fireEvent.click(optionButton('B'));
    expect(addButton()).toBeEnabled();
  });

  it('stops offering options once the maximum is reached', () => {
    renderPicker([group({ maxSelections: 2, options: [opt('A'), opt('B'), opt('C')] })]);

    fireEvent.click(optionButton('A'));
    fireEvent.click(optionButton('B'));

    expect(optionButton('C')).toBeDisabled();
    fireEvent.click(optionButton('A'));
    expect(optionButton('C')).toBeEnabled();
  });

  it('swaps the choice in a pick-one group', () => {
    const { onConfirm } = renderPicker([group({ maxSelections: 1, options: [opt('Whole'), opt('Oat')] })]);

    fireEvent.click(optionButton('Whole'));
    fireEvent.click(optionButton('Oat'));
    fireEvent.click(addButton());

    expect(onConfirm.mock.calls[0][0].modifierOptionIds).toEqual(['Oat']);
  });

  it('disables a sold-out option', () => {
    renderPicker([group({ options: [opt('Whole'), opt('Oat', { soldOut: true })] })]);

    expect(optionButton(/Oat.*sold out/)).toBeDisabled();
    expect(optionButton('Whole')).toBeEnabled();
  });

  it('starts with live defaults selected, so a required group is already satisfied', () => {
    const { onConfirm } = renderPicker([
      group({
        isRequired: true,
        options: [opt('Whole', { isDefault: true }), opt('Oat', { isDefault: true, soldOut: true })],
      }),
    ]);

    expect(optionButton('Whole')).toHaveAttribute('aria-pressed', 'true');
    expect(addButton()).toBeEnabled();
    fireEvent.click(addButton());
    expect(onConfirm.mock.calls[0][0].modifierOptionIds).toEqual(['Whole']);
  });

  it('returns a trimmed note', () => {
    const { onConfirm, onClose } = renderPicker([group({ options: [opt('Whole')] })]);

    fireEvent.change(screen.getByLabelText('Note'), { target: { value: '  extra hot ' } });
    fireEvent.click(addButton());

    expect(onConfirm.mock.calls[0][0].notes).toBe('extra hot');
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the price change on an option', () => {
    renderPicker([group({ options: [opt('Oat', { priceDelta: 0.5 }), opt('Small', { priceDelta: -1 })] })]);

    expect(optionButton('Oat +$0.50')).toBeInTheDocument();
    expect(optionButton('Small -$1.00')).toBeInTheDocument();
  });
});
