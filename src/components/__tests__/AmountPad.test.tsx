import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import AmountPad from '../AmountPad';

const onConfirm = vi.fn();
const onCancel = vi.fn();

beforeEach(() => {
  onConfirm.mockReset();
  onCancel.mockReset();
});

function setup(props: Partial<Parameters<typeof AmountPad>[0]> = {}) {
  render(<AmountPad open title="Item" minCents={50} maxCents={5000} onConfirm={onConfirm} onCancel={onCancel} {...props} />);
}

const press = (...keys: string[]) => keys.forEach((key) => fireEvent.click(screen.getByRole('button', { name: key })));

describe('AmountPad', () => {
  it('reads keys as cents, like a till keypad', () => {
    setup();
    expect(screen.getByLabelText('Amount')).toHaveTextContent('$0.00');
    press('2', '5', '0');
    expect(screen.getByLabelText('Amount')).toHaveTextContent('$2.50');
    press('00');
    expect(screen.getByLabelText('Amount')).toHaveTextContent('$250.00');
  });

  it('confirms the amount in cents', () => {
    setup();
    press('1', '2', '5');
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onConfirm).toHaveBeenCalledWith(125);
  });

  it('will not confirm nothing, or an amount outside the bounds', () => {
    setup();
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    press('1');
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Must be $0.50 to $50.00');
    press('0', '0', '0', '0');
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('backspaces, clears, and cancels', () => {
    setup();
    press('9', '9');
    fireEvent.click(screen.getByRole('button', { name: 'Backspace' }));
    expect(screen.getByLabelText('Amount')).toHaveTextContent('$0.09');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByLabelText('Amount')).toHaveTextContent('$0.00');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });

  it('stops growing at a sane length', () => {
    setup();
    press('9', '9', '9', '9', '9', '9', '9', '9', '9', '9');
    expect(screen.getByLabelText('Amount')).toHaveTextContent('$999999.99');
  });
});
