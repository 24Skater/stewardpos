import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useEffectiveQuickKeys, useQuickKeyGrid, useSaveQuickKeys } from '../useQuickKeys';
import { queryKeys } from '../keys';

/** Real SDK under the hooks, fetch stubbed: asserts the paths and bodies the grid sends. */
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, Wrapper };
}

function lastCall(): [string, RequestInit] {
  const call = fetchMock.mock.calls.at(-1);
  if (!call) throw new Error('fetch was not called');
  return [String(call[0]), (call[1] ?? {}) as RequestInit];
}

describe('quick key hooks', () => {
  it('loads the effective grid for the till', async () => {
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useEffectiveQuickKeys(), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(lastCall()[0]).toMatch(/\/api\/quick-keys\/effective$/);
  });

  it('does not load the effective grid until enabled', async () => {
    const { Wrapper } = wrapper();
    const { result } = renderHook(() => useEffectiveQuickKeys(false), { wrapper: Wrapper });

    await waitFor(() => expect(result.current.fetchStatus).toBe('idle'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('loads one register grid, or the store-wide grid without a register', async () => {
    const { Wrapper } = wrapper();
    const reg = renderHook(() => useQuickKeyGrid('reg-1'), { wrapper: Wrapper });
    await waitFor(() => expect(reg.result.current.isSuccess).toBe(true));
    expect(lastCall()[0]).toMatch(/\/api\/quick-keys\?registerId=reg-1$/);

    const store = renderHook(() => useQuickKeyGrid(null), { wrapper: Wrapper });
    await waitFor(() => expect(store.result.current.isSuccess).toBe(true));
    expect(lastCall()[0]).toMatch(/\/api\/quick-keys$/);
  });

  it('saves the grid in order and invalidates every quick-key query', async () => {
    const { client, Wrapper } = wrapper();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useSaveQuickKeys(), { wrapper: Wrapper });

    await act(() => result.current.mutateAsync({ registerId: null, productIds: ['p2', 'p1'] }));

    const [url, init] = lastCall();
    expect(url).toMatch(/\/api\/quick-keys$/);
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body))).toEqual({ registerId: null, productIds: ['p2', 'p1'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.quickKeys.all });
  });
});
