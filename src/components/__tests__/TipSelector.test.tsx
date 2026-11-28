import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import TipSelector from '../TipSelector';

const onChange = vi.fn();

beforeEach(() => {
  onChange.mockReset();
});

function setup(props: Partial<Parameters<typeof TipSelector>[0]> = {}) {
  render(
    <TipSelector presetsBps={[1500, 2000]} allowCustom baseDollars={20} value={null} onChange={onChange} {...props} />
  );
}

describe('TipSelector', () => {
  it('shows each preset with its dollar amount', () => {
    setup();
    expect(screen.getByText('15%')).toBeInTheDocument();
    expect(screen.getByText('$3.00')).toBeInTheDocument();
    expect(screen.getByText('$4.00')).toBeInTheDocument();
  });

  it('reports a preset, a custom amount, and no tip', () => {
    setup();
    fireEvent.click(screen.getByText('20%'));
    expect(onChange).toHaveBeenLastCalledWith({ presetBps: 2000 });

    fireEvent.change(screen.getByLabelText('Custom tip'), { target: { value: '2.50' } });
    expect(onChange).toHaveBeenLastCalledWith({ amountCents: 250 });

    fireEvent.click(screen.getByText('No tip'));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('treats a zero custom amount as no tip', () => {
    setup();
    fireEvent.change(screen.getByLabelText('Custom tip'), { target: { value: '0' } });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('hides the custom field when custom tips are off and marks the chosen preset', () => {
    setup({ allowCustom: false, value: { presetBps: 1500 } });
    expect(screen.queryByLabelText('Custom tip')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /15%/ })).toHaveAttribute('aria-pressed', 'true');
  });
});
