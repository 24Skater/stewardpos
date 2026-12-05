import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

/** Product form: bind modifier groups and toggle sold out, each saving on its own. */

const group = (id: string, name: string) => ({
  id,
  name,
  defaultMinSelections: 0,
  defaultMaxSelections: 1,
  defaultIsRequired: false,
  options: [],
});

const api = {
  groups: { list: vi.fn() },
  product: { groups: vi.fn(), setGroups: vi.fn(), setSoldOut: vi.fn() },
};
vi.mock('@/lib/api', () => ({ modifiersApi: api }));
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn(), dismiss: vi.fn(), toasts: [] }),
}));

const { default: ProductModifierSettings } = await import('../ProductModifierSettings');

beforeEach(() => {
  vi.clearAllMocks();
  api.groups.list.mockResolvedValue([group('g1', 'Milk'), group('g2', 'Size')]);
  api.product.groups.mockResolvedValue([
    { groupId: 'g1', name: 'Milk', sortOrder: 0, minSelections: 1, maxSelections: 1, isRequired: false, options: [] },
  ]);
  api.product.setGroups.mockResolvedValue([]);
  api.product.setSoldOut.mockResolvedValue({ soldOut: true });
});

describe('ProductModifierSettings', () => {
  it('binds another group and keeps an existing override', async () => {
    render(<ProductModifierSettings productId="p1" initialSoldOut={false} />);
    await waitFor(() => expect(screen.getByLabelText('Milk')).toBeChecked());

    fireEvent.click(screen.getByLabelText('Size'));

    await waitFor(() =>
      expect(api.product.setGroups).toHaveBeenCalledWith('p1', [
        { groupId: 'g1', sortOrder: 0, overrideMin: 1, overrideMax: null, overrideIsRequired: null },
        { groupId: 'g2', sortOrder: 1, overrideMin: null, overrideMax: null, overrideIsRequired: null },
      ])
    );
  });

  it('saves the sold-out flag', async () => {
    render(<ProductModifierSettings productId="p1" initialSoldOut={false} />);

    fireEvent.click(screen.getByRole('switch', { name: 'Sold out' }));

    await waitFor(() => expect(api.product.setSoldOut).toHaveBeenCalledWith('p1', true));
  });
});
