import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueuedSale } from '@/lib/offline/saleQueue';
import { reportServerReachable } from '@/lib/offline/reachability';

const listQueue = vi.fn();
const syncNow = vi.fn();
const toast = vi.fn();

vi.mock('@/lib/offline/saleQueue', () => ({
  QUEUE_EVENT: 'steward-sale-queue',
  listQueue: () => listQueue(),
  syncNow: () => syncNow(),
  lastSyncAt: () => 123,
}));
vi.mock('@/hooks/use-toast', () => ({ toast: (...a: unknown[]) => toast(...a) }));

const { useSaleQueue, useSaleQueueSync } = await import('../useSaleQueue');
const { default: ConnectionIndicator } = await import('@/components/register/ConnectionIndicator');

const entry = (key: string, rejected = false) =>
  ({ idempotencyKey: key, ...(rejected ? { rejection: { status: 403, message: 'read only', at: 1 } } : {}) }) as unknown as QueuedSale;

beforeEach(() => {
  listQueue.mockReset().mockResolvedValue([]);
  syncNow.mockReset().mockResolvedValue({ sent: 0, flagged: 0, stopped: false });
  toast.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useSaleQueue', () => {
  it('lists the queue, separates refused sales and follows queue changes', async () => {
    listQueue.mockResolvedValue([entry('a'), entry('b', true)]);
    const { result } = renderHook(() => useSaleQueue());

    await waitFor(() => expect(result.current.entries).toHaveLength(2));
    expect(result.current.flagged.map((e) => e.idempotencyKey)).toEqual(['b']);
    expect(result.current.lastSync).toBe(123);

    listQueue.mockResolvedValue([]);
    act(() => {
      window.dispatchEvent(new Event('steward-sale-queue'));
    });
    await waitFor(() => expect(result.current.entries).toHaveLength(0));
  });

  it('survives a queue that cannot be read', async () => {
    listQueue.mockRejectedValue(new Error('no idb'));
    const { result } = renderHook(() => useSaleQueue());
    await waitFor(() => expect(listQueue).toHaveBeenCalled());
    expect(result.current.entries).toEqual([]);
  });
});

describe('useSaleQueueSync', () => {
  it('syncs on start, on online, when the server comes back, and on a timer', async () => {
    vi.useFakeTimers();
    renderHook(() => useSaleQueueSync());
    expect(syncNow).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event('online'));
    expect(syncNow).toHaveBeenCalledTimes(2);

    act(() => reportServerReachable(false));
    expect(syncNow).toHaveBeenCalledTimes(2); // going down never triggers a send
    act(() => reportServerReachable(true));
    expect(syncNow).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(syncNow).toHaveBeenCalledTimes(4);
  });

  it('stops listening when unmounted', () => {
    const { unmount } = renderHook(() => useSaleQueueSync());
    unmount();
    syncNow.mockClear();
    window.dispatchEvent(new Event('online'));
    expect(syncNow).not.toHaveBeenCalled();
  });

  it('tells the cashier what was sent and what a manager must review', async () => {
    syncNow.mockResolvedValueOnce({ sent: 1, flagged: 0, stopped: false });
    renderHook(() => useSaleQueueSync());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Offline sales sent', description: '1 saved sale synced.' })));

    syncNow.mockResolvedValueOnce({ sent: 2, flagged: 0, stopped: false });
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: '2 saved sales synced.' })));

    syncNow.mockResolvedValueOnce({ sent: 0, flagged: 1, stopped: false });
    window.dispatchEvent(new Event('online'));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'A saved sale was not accepted', variant: 'destructive' }))
    );
  });
});

describe('ConnectionIndicator queue count', () => {
  it('shows how many sales wait and how many need review', async () => {
    listQueue.mockResolvedValue([entry('a'), entry('b', true)]);
    render(<ConnectionIndicator />);
    expect(await screen.findByText(/2 unsynced sales, 1 needs review/)).toBeInTheDocument();
  });

  it('uses the singular for one waiting sale', async () => {
    listQueue.mockResolvedValue([entry('a')]);
    render(<ConnectionIndicator />);
    expect(await screen.findByText(/1 unsynced sale$/)).toBeInTheDocument();
  });
});
