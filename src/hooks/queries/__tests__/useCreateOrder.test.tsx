import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { CreateOrderRequest } from '@/lib/api';
import { queryKeys } from '../keys';

vi.mock('@/lib/api', () => ({
  ordersApi: { create: vi.fn(() => Promise.resolve({ id: 'o1' })) },
}));

const { useCreateOrder } = await import('../useOrders');

describe('useCreateOrder', () => {
  it('refetches the membership badge after a sale', async () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useCreateOrder(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ body: {} as CreateOrderRequest });
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.memberships.all });
  });
});
