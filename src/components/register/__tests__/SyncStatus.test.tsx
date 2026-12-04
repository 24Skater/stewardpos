import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueuedSale } from '@/lib/offline/saleQueue';
import { reportServerReachable } from '@/lib/offline/reachability';

const listQueue = vi.fn();
const syncNow = vi.fn();
let lastSync: number | null = null;

vi.mock('@/lib/offline/saleQueue', () => ({
  QUEUE_EVENT: 'steward-sale-queue',
  listQueue: () => listQueue(),
  syncNow: () => syncNow(),
  lastSyncAt: () => lastSync,
}));

const { default: ConnectionIndicator } = await import('../ConnectionIndicator');

const entry = (key: string, message?: string) =>
  ({
    idempotencyKey: key,
    shownTotalCents: 1250,
    offlineCreatedAt: 1_700_000_000_000,
    ...(message ? { rejection: { status: 403, message, at: 1 } } : {}),
  }) as unknown as QueuedSale;

beforeEach(() => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  reportServerReachable(true);
  lastSync = null;
  listQueue.mockReset().mockResolvedValue([]);
  syncNow.mockReset().mockResolvedValue({ sent: 0, flagged: 0, stopped: false });
});

afterEach(() => vi.restoreAllMocks());

describe('ConnectionIndicator sync state', () => {
  it('shows never synced and no button when nothing is queued', async () => {
    render(<ConnectionIndicator />);
    expect(screen.getByRole('status')).toHaveTextContent('Last sync: never');
    expect(screen.queryByRole('button', { name: /Sync now/ })).toBeNull();
  });

  it('shows the last sync time, the queued count and a Sync now button', async () => {
    lastSync = 1_700_000_000_000;
    listQueue.mockResolvedValue([entry('a'), entry('b')]);
    render(<ConnectionIndicator />);

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('2 unsynced sales'));
    expect(screen.getByRole('status')).not.toHaveTextContent('Last sync: never');
    expect(screen.getByRole('button', { name: /Sync now/ })).toBeEnabled();
  });

  it('runs a sync, disables the button while it runs and re-enables it after', async () => {
    listQueue.mockResolvedValue([entry('a')]);
    let finish: (v: unknown) => void = () => undefined;
    syncNow.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<ConnectionIndicator />);

    fireEvent.click(await screen.findByRole('button', { name: /Sync now/ }));
    expect(await screen.findByRole('button', { name: /Syncing/ })).toBeDisabled();
    expect(syncNow).toHaveBeenCalledTimes(1);

    await act(async () => finish({ sent: 1, flagged: 0, stopped: false }));
    expect(screen.getByRole('button', { name: /Sync now/ })).toBeEnabled();
  });

  it('disables Sync now while offline', async () => {
    listQueue.mockResolvedValue([entry('a')]);
    render(<ConnectionIndicator />);
    await screen.findByRole('button', { name: /Sync now/ });
    act(() => reportServerReachable(false));
    expect(screen.getByRole('button', { name: /Sync now/ })).toBeDisabled();
  });

  it('lists refused sales with their reason', async () => {
    listQueue.mockResolvedValue([entry('a'), entry('b', 'Subscription is read only')]);
    render(<ConnectionIndicator />);

    await screen.findByText('Refused sales');
    expect(screen.getByRole('status')).toHaveTextContent('1 needs review');
    expect(screen.getByText(/Subscription is read only/)).toBeInTheDocument();
    expect(screen.getByText('$12.50')).toBeInTheDocument();
  });
});
