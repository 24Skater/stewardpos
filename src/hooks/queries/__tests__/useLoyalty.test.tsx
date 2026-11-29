import { describe, it, expect, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useLoyaltyLookup, useLoyaltyProgram, useSaveLoyaltyProgram } from '../useLoyalty';
import { queryKeys } from '../keys';

const api = vi.hoisted(() => ({ program: vi.fn(), saveProgram: vi.fn(), lookup: vi.fn() }));
vi.mock('@/lib/api', () => ({ loyaltyApi: api }));

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, wrapper };
}

describe('loyalty hooks', () => {
  it('reads the program', async () => {
    api.program.mockResolvedValue({ mode: 'off', program: null });
    const { result } = renderHook(() => useLoyaltyProgram(), { wrapper: setup().wrapper });
    await waitFor(() => expect(result.current.data?.mode).toBe('off'));
  });

  it('looks a customer up only when enabled and given an id', async () => {
    api.lookup.mockResolvedValue({ mode: 'internal', points: 5 });
    const { wrapper } = setup();
    const idle = renderHook(() => useLoyaltyLookup('c1', false), { wrapper });
    const none = renderHook(() => useLoyaltyLookup(null), { wrapper });
    expect(idle.result.current.fetchStatus).toBe('idle');
    expect(none.result.current.fetchStatus).toBe('idle');
    const live = renderHook(() => useLoyaltyLookup('c1'), { wrapper });
    await waitFor(() => expect(live.result.current.data?.points).toBe(5));
    expect(api.lookup).toHaveBeenCalledWith('c1');
  });

  it('refreshes the program after a save', async () => {
    api.saveProgram.mockResolvedValue({});
    const { client, wrapper } = setup();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useSaveLoyaltyProgram(), { wrapper });
    await act(() => result.current.mutateAsync({ name: 'R', pointsPerDollar: 1, pointsRedemptionRate: 100, minPointsRedemption: 1, tiers: [] }));
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.loyalty.program });
  });
});
