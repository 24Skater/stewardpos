import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

/** Quick-key editor: the grid saves in the order shown, and each register has its own. */

const PRODUCTS = [
  { id: 'a', name: 'Apple' },
  { id: 'b', name: 'Book' },
  { id: 'c', name: 'Cup' },
];
const REGISTERS = [{ id: 'r1', name: 'Yard', displayCode: 'YARD-01' }];

const grids: Record<string, Array<{ id: string; registerId: string | null; productId: string; position: number }>> = {
  all: [
    { id: 'k1', registerId: null, productId: 'b', position: 1 },
    { id: 'k0', registerId: null, productId: 'a', position: 0 },
  ],
  r1: [],
};
const saveMutate = vi.fn();

vi.mock('@/hooks/queries', () => ({
  useProducts: () => ({ data: PRODUCTS }),
  useRegisters: () => ({ data: REGISTERS }),
  useQuickKeyGrid: (registerId: string | null) => ({ data: grids[registerId ?? 'all'], isPending: false }),
  useSaveQuickKeys: () => ({ mutateAsync: saveMutate, isPending: false }),
}));
const toast = vi.fn();
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast, dismiss: vi.fn(), toasts: [] }),
}));
vi.mock('@/components/AdminLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const { default: AdminQuickKeys } = await import('../admin/AdminQuickKeys');

const order = () => screen.getAllByRole('listitem').map((li) => li.textContent);

beforeEach(() => {
  saveMutate.mockReset();
  saveMutate.mockResolvedValue([]);
  toast.mockReset();
});

describe('AdminQuickKeys', () => {
  it('loads the grid in saved position order', async () => {
    render(<AdminQuickKeys />);
    await waitFor(() => expect(order()[0]).toContain('Apple'));
    expect(order()[1]).toContain('Book');
  });

  it('saves the order after a move, an add and a remove', async () => {
    render(<AdminQuickKeys />);
    await screen.findByText('Apple');

    fireEvent.click(screen.getByRole('button', { name: 'Move Apple down' }));
    fireEvent.change(screen.getByLabelText('Add a product'), { target: { value: 'c' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Book' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save quick keys' }));

    await waitFor(() => expect(saveMutate).toHaveBeenCalledWith({ registerId: null, productIds: ['a', 'c'] }));
  });

  it('edits one register grid on its own', async () => {
    render(<AdminQuickKeys />);
    await screen.findByText('Apple');

    fireEvent.change(screen.getByLabelText('Applies to'), { target: { value: 'r1' } });
    await screen.findByText('No quick keys yet.');
    fireEvent.change(screen.getByLabelText('Add a product'), { target: { value: 'b' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save quick keys' }));

    await waitFor(() => expect(saveMutate).toHaveBeenCalledWith({ registerId: 'r1', productIds: ['b'] }));
  });

  it('says so when the save is refused', async () => {
    saveMutate.mockRejectedValue(new Error('Too many'));
    render(<AdminQuickKeys />);
    await screen.findByText('Apple');
    fireEvent.click(screen.getByRole('button', { name: 'Save quick keys' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' })));
  });
});
