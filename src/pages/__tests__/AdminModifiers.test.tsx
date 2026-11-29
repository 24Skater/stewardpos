import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

/** Modifier admin: groups and options can be created, flagged sold out and removed. */

const GROUP = {
  id: 'g1',
  name: 'Milk',
  defaultMinSelections: 1,
  defaultMaxSelections: 1,
  defaultIsRequired: true,
  options: [{ id: 'o1', groupId: 'g1', name: 'Oat', priceDelta: 0.5, sortOrder: 0, isDefault: false, soldOut: false }],
};

const api = {
  groups: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
  options: { create: vi.fn(), update: vi.fn(), remove: vi.fn() },
  product: { groups: vi.fn(), setGroups: vi.fn(), setSoldOut: vi.fn() },
};
vi.mock('@/lib/api', () => ({ modifiersApi: api }));
const toast = vi.fn();
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast, dismiss: vi.fn(), toasts: [] }),
}));
vi.mock('@/components/AdminLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const { default: AdminModifiers } = await import('../admin/AdminModifiers');

beforeEach(() => {
  vi.clearAllMocks();
  api.groups.list.mockResolvedValue([GROUP]);
  api.groups.create.mockResolvedValue({});
  api.options.create.mockResolvedValue({});
  api.options.update.mockResolvedValue({});
});

const renderPage = () => render(<MemoryRouter><AdminModifiers /></MemoryRouter>);

describe('AdminModifiers', () => {
  it('lists groups with their rules and options', async () => {
    renderPage();

    expect(await screen.findByText('Milk')).toBeInTheDocument();
    expect(screen.getByText('Required, minimum 1, up to 1')).toBeInTheDocument();
    expect(screen.getByText('Oat')).toBeInTheDocument();
    expect(screen.getByText('+$0.50')).toBeInTheDocument();
  });

  it('creates a group with a blank maximum as no limit', async () => {
    renderPage();
    await screen.findByText('Milk');

    fireEvent.change(screen.getByLabelText('Group name'), { target: { value: 'Extras' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add group' }));

    await waitFor(() =>
      expect(api.groups.create).toHaveBeenCalledWith({
        name: 'Extras',
        defaultMinSelections: 0,
        defaultMaxSelections: null,
        defaultIsRequired: false,
      })
    );
  });

  it('adds an option with a price change in dollars', async () => {
    renderPage();
    await screen.findByText('Milk');

    fireEvent.change(screen.getByLabelText('Option name'), { target: { value: 'Soy' } });
    fireEvent.change(screen.getByLabelText('Price change ($)'), { target: { value: '0.75' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add option' }));

    await waitFor(() =>
      expect(api.options.create).toHaveBeenCalledWith('g1', expect.objectContaining({ name: 'Soy', priceDelta: 0.75 }))
    );
  });

  it('toggles an option sold out', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('switch', { name: 'Sold out: Oat' }));

    await waitFor(() => expect(api.options.update).toHaveBeenCalledWith('o1', { soldOut: true }));
  });
});
