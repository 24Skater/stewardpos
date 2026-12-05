import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

/** Admin gift card list: last four and balance only, history on demand, off when the feature is off. */

const list = vi.fn();
const history = vi.fn();
const settingsGet = vi.fn();

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    giftCardsApi: { list: (q: unknown) => list(q), history: (id: string) => history(id) },
    adminApi: { settings: { get: () => settingsGet() } },
  };
});
vi.mock('@/components/AdminLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const { default: AdminGiftCards } = await import('../admin/AdminGiftCards');

const CARDS = [
  { id: 'c1', last4: 'WXYZ', status: 'active', expiresAt: null, balanceCents: 4250, createdAt: Date.parse('2026-03-01') },
  { id: 'c2', last4: 'ABCD', status: 'void', expiresAt: Date.parse('2027-01-01'), balanceCents: 0, createdAt: Date.parse('2026-02-01') },
];

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AdminGiftCards />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  settingsGet.mockResolvedValue({ features: { giftCards: true } });
  list.mockResolvedValue({ cards: CARDS, total: 40, hasMore: true });
  history.mockResolvedValue([
    { id: 'l2', kind: 'redeem', amountCents: -500, orderId: 'o1', createdAt: 2 },
    { id: 'l1', kind: 'issue', amountCents: 4750, orderId: null, createdAt: 1 },
  ]);
});

describe('AdminGiftCards', () => {
  it('lists cards by last four with balance and status, and nothing that looks like a code', async () => {
    const { container } = renderPage();

    expect(await screen.findByText('Ending WXYZ')).toBeInTheDocument();
    expect(screen.getByText('$42.50')).toBeInTheDocument();
    expect(screen.getByText('void')).toBeInTheDocument();
    expect(screen.getByText('Showing 1-25 of 40')).toBeInTheDocument();
    // No 16-character code and no hash shape anywhere on the page.
    expect(container.textContent).not.toMatch(/[A-Z0-9]{16}|[a-f0-9]{64}/);
  });

  it('pages with Next and Previous', async () => {
    renderPage();
    await screen.findByText('Ending WXYZ');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(list).toHaveBeenLastCalledWith({ limit: 25, offset: 25 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(list).toHaveBeenLastCalledWith({ limit: 25, offset: 0 }));
  });

  it('opens a card history with signed amounts', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'History of the card ending WXYZ' }));

    const dialog = await screen.findByRole('dialog');
    expect(history).toHaveBeenCalledWith('c1');
    expect(await within(dialog).findByText('-$5.00')).toBeInTheDocument();
    expect(within(dialog).getByText('$47.50')).toBeInTheDocument();
  });

  it('says so, and lists nothing, when gift cards are off', async () => {
    settingsGet.mockResolvedValue({ features: {} });
    renderPage();
    expect(await screen.findByText('Gift cards are off')).toBeInTheDocument();
    expect(screen.queryByText('Ending WXYZ')).not.toBeInTheDocument();
  });

  it('shows an empty state and a load error', async () => {
    list.mockResolvedValue({ cards: [], total: 0, hasMore: false });
    renderPage();
    expect(await screen.findByText('No gift cards yet')).toBeInTheDocument();
  });

  it('reports a list failure', async () => {
    list.mockRejectedValue(new Error('nope'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('nope');
  });
});
