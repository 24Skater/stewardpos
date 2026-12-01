import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { DisplayCartRequest } from '@/lib/api';

/** The register half: debounced pushes, the paid marker, and adopting the customer's tip once. */
const api = vi.hoisted(() => ({ pushCart: vi.fn(), chosenTip: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  displayApi: api,
}));

const { useCustomerDisplaySync } = await import('../useCustomerDisplaySync');

const CART: DisplayCartRequest = { items: [{ productId: 'p1', quantity: 1 }], paymentStatus: 'idle' };
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });

beforeEach(() => {
  vi.useFakeTimers();
  api.pushCart.mockReset().mockResolvedValue({ view: {}, tip: null });
  api.chosenTip.mockReset().mockResolvedValue({ tip: null });
});
afterEach(() => vi.useRealTimers());

describe('useCustomerDisplaySync', () => {
  it('does nothing while the feature is off', async () => {
    renderHook(() => useCustomerDisplaySync({ enabled: false, cart: CART, onCustomerTip: vi.fn() }));
    await flush();
    expect(api.pushCart).not.toHaveBeenCalled();
  });

  it('pushes the cart once after the debounce, and an empty cart when it is cleared', async () => {
    const { rerender } = renderHook(({ cart }) => useCustomerDisplaySync({ enabled: true, cart, onCustomerTip: vi.fn() }), {
      initialProps: { cart: CART as DisplayCartRequest | null },
    });
    await flush();
    expect(api.pushCart).toHaveBeenCalledTimes(1);
    expect(api.pushCart).toHaveBeenLastCalledWith(CART);

    rerender({ cart: null });
    await flush();
    expect(api.pushCart).toHaveBeenLastCalledWith({ items: [], paymentStatus: 'idle' });
  });

  it('marks the sale paid with the last cart', async () => {
    const { result } = renderHook(() => useCustomerDisplaySync({ enabled: true, cart: CART, onCustomerTip: vi.fn() }));
    await flush();
    await act(async () => result.current.markPaid());
    expect(api.pushCart).toHaveBeenLastCalledWith({ ...CART, paymentStatus: 'paid' });
  });

  it('applies a tip the customer chose once, not on every poll', async () => {
    const onCustomerTip = vi.fn();
    api.chosenTip.mockResolvedValue({ tip: { presetBps: 2000 } });
    renderHook(() => useCustomerDisplaySync({ enabled: true, cart: CART, onCustomerTip }));
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(onCustomerTip).toHaveBeenCalledTimes(1);
    expect(onCustomerTip).toHaveBeenCalledWith({ presetBps: 2000 });
  });

  it('survives a failing display call without throwing', async () => {
    api.pushCart.mockRejectedValue(new Error('offline'));
    renderHook(() => useCustomerDisplaySync({ enabled: true, cart: CART, onCustomerTip: vi.fn() }));
    await expect(flush()).resolves.not.toThrow();
  });
});
