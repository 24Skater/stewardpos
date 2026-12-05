import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiClientError } from '@/lib/api-client';
import type { QueuedSale } from '@/lib/offline/saleQueue';

/** T-43: the close gate on the till, client side and as the server answers it. */

const current = vi.fn();
const closeDrawer = vi.fn();
vi.mock('@/lib/api', () => ({
  drawerApi: {
    current: () => current(),
    open: vi.fn(),
    close: (...args: unknown[]) => closeDrawer(...args),
  },
}));

const listQueue = vi.fn();
const syncNow = vi.fn();
vi.mock('@/lib/offline/saleQueue', () => ({
  QUEUE_EVENT: 'steward-sale-queue',
  listQueue: () => listQueue(),
  syncNow: () => syncNow(),
  lastSyncAt: () => null,
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn(), dismiss: vi.fn(), toasts: [] }),
}));

const CashDrawerDialog = (await import('../CashDrawerDialog')).default;

const entry = (key: string, refused = false) =>
  ({ idempotencyKey: key, ...(refused ? { rejection: { status: 403, message: 'no', at: 1 } } : {}) }) as unknown as QueuedSale;

function renderDrawer() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CashDrawerDialog open onOpenChange={vi.fn()} />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  current.mockResolvedValue({ id: 'ds1', openedByName: 'Casey', openingFloat: 100, expectedCash: 250 });
  listQueue.mockResolvedValue([]);
  syncNow.mockResolvedValue({ sent: 0, flagged: 0, stopped: false });
});

describe('CashDrawerDialog offline close gate', () => {
  it('blocks Close Drawer while sales are queued and says how many wait and are refused', async () => {
    listQueue.mockResolvedValue([entry('a'), entry('b', true)]);
    renderDrawer();

    fireEvent.change(await screen.findByLabelText('Counted cash'), { target: { value: '250' } });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('2 offline sales are not synced (1 waiting, 1 refused)');
    expect(screen.getByRole('button', { name: 'Close Drawer' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /Sync now/ }));
    await waitFor(() => expect(syncNow).toHaveBeenCalled());
  });

  it('sends the queue counts as the close request offline argument', async () => {
    closeDrawer.mockResolvedValue({ variance: 0 });
    renderDrawer();

    fireEvent.change(await screen.findByLabelText('Counted cash'), { target: { value: '250' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close Drawer' }));

    await waitFor(() => expect(closeDrawer).toHaveBeenCalledWith(250, undefined, undefined, { queued: 0, refused: 0 }));
  });

  it('shows the server refusal with Sync now when the server still reports pending sales', async () => {
    closeDrawer.mockRejectedValue(
      new ApiClientError(409, 'This register still has 1 offline sale', undefined, { code: 'OFFLINE_SALES_PENDING' })
    );
    renderDrawer();

    fireEvent.change(await screen.findByLabelText('Counted cash'), { target: { value: '250' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close Drawer' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('This register still has 1 offline sale');
    expect(screen.getByRole('button', { name: /Sync now/ })).toBeInTheDocument();
  });
});
