import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { DisplayCartRequest, DisplaySnapshot } from '@/lib/api/display';

const api = vi.hoisted(() => ({ putCart: vi.fn(), choice: vi.fn() }));
vi.mock('@/lib/api/display', () => ({ displayApi: api }));

import { useDisplayLink } from '../useDisplayLink';
import { DISPLAY_CHANNEL } from '@/lib/customer-display-client';

const mirror: DisplaySnapshot = {
  lines: [], subtotalCents: 0, discountCents: 0, taxCents: 0, tipCents: 0, totalCents: 0, tipPrompt: null, paymentStatus: 'idle', thankYou: false,
};
const sale: DisplayCartRequest = { items: [{ productId: 'p1', quantity: 1 }], paymentStatus: 'cart' };
const empty: DisplayCartRequest = { items: [], paymentStatus: 'cart' };

class FakeChannel {
  static open: FakeChannel[] = [];
  static received: unknown[] = [];
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  constructor(public name: string) {
    FakeChannel.open.push(this);
  }
  postMessage(data: unknown) {
    FakeChannel.received.push(data);
  }
  close() {
    FakeChannel.open = FakeChannel.open.filter((c) => c !== this);
  }
}

beforeEach(() => {
  api.putCart.mockReset();
  api.choice.mockReset();
  api.putCart.mockResolvedValue(mirror);
  FakeChannel.open = [];
  FakeChannel.received = [];
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe('useDisplayLink', () => {
  it('does nothing while the feature is off', async () => {
    renderHook(() => useDisplayLink({ enabled: false, cart: sale, watchTips: true, onTip: vi.fn() }));

    await tick(5000);

    expect(api.putCart).not.toHaveBeenCalled();
    expect(api.choice).not.toHaveBeenCalled();
  });

  it('pushes the cart after a pause and relays the reply to a display in this browser', async () => {
    renderHook(() => useDisplayLink({ enabled: true, cart: sale, watchTips: false, onTip: vi.fn() }));

    await tick(100);
    expect(api.putCart).not.toHaveBeenCalled();
    await tick(300);

    expect(api.putCart).toHaveBeenCalledWith(sale);
    expect(FakeChannel.open[0].name).toBe(DISPLAY_CHANNEL);
    expect(FakeChannel.received).toEqual([mirror]);
  });

  it('never lets a display failure surface', async () => {
    api.putCart.mockRejectedValue(new Error('down'));
    renderHook(() => useDisplayLink({ enabled: true, cart: sale, watchTips: false, onTip: vi.fn() }));

    await tick(400);

    expect(api.putCart).toHaveBeenCalled();
  });

  it('applies a tip the customer chose once, not on every poll', async () => {
    const onTip = vi.fn();
    api.choice.mockResolvedValue({ id: 'c1', tip: { presetBps: 1500 } });
    renderHook(() => useDisplayLink({ enabled: true, cart: sale, watchTips: true, onTip }));

    await tick(2100);
    await tick(2000);

    expect(api.choice).toHaveBeenCalledTimes(2);
    expect(onTip).toHaveBeenCalledTimes(1);
    expect(onTip).toHaveBeenCalledWith({ presetBps: 1500 });
  });

  it('survives a failed choice poll and ignores an empty answer', async () => {
    const onTip = vi.fn();
    api.choice.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(null);
    renderHook(() => useDisplayLink({ enabled: true, cart: sale, watchTips: true, onTip }));

    await tick(4100);

    expect(onTip).not.toHaveBeenCalled();
  });

  it('does not poll with an empty cart or with tips off', async () => {
    renderHook(() => useDisplayLink({ enabled: true, cart: empty, watchTips: true, onTip: vi.fn() }));
    renderHook(() => useDisplayLink({ enabled: true, cart: sale, watchTips: false, onTip: vi.fn() }));

    await tick(5000);

    expect(api.choice).not.toHaveBeenCalled();
  });

  it('shows the thank-you, and keeps the emptied cart from cutting it short', async () => {
    const { result, rerender } = renderHook(({ cart }) => useDisplayLink({ enabled: true, cart, watchTips: false, onTip: vi.fn() }), {
      initialProps: { cart: sale },
    });
    await tick(400);
    api.putCart.mockClear();

    act(() => result.current.announcePaid());
    rerender({ cart: empty });
    await tick(400);

    expect(api.putCart).toHaveBeenCalledTimes(1);
    expect(api.putCart).toHaveBeenCalledWith({ items: [], paymentStatus: 'paid' });

    await tick(9000);
    rerender({ cart: { ...empty, paymentStatus: 'paying' } });
    await tick(400);
    expect(api.putCart).toHaveBeenCalledTimes(2);
  });

  it('announces nothing when disabled', async () => {
    const { result } = renderHook(() => useDisplayLink({ enabled: false, cart: sale, watchTips: false, onTip: vi.fn() }));

    act(() => result.current.announcePaid());
    await tick(500);

    expect(api.putCart).not.toHaveBeenCalled();
  });

  it('works in a browser without BroadcastChannel', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    renderHook(() => useDisplayLink({ enabled: true, cart: sale, watchTips: false, onTip: vi.fn() }));

    await tick(400);

    expect(api.putCart).toHaveBeenCalled();
  });
});
