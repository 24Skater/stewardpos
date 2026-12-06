import { describe, it, expect, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

/** The Dashboard's "today" tile asks the server for `period=today`, so each location counts its own today. */
const salesSummary = vi.fn(async () => ({ from: 0, to: 0, orderCount: 0, net: 0 }));

vi.mock('@/lib/api', () => ({
  customersApi: { list: async () => [] },
  discountsApi: { stats: async () => ({ totalDiscounts: 0, totalDiscountAmount: 0 }) },
  productsApi: { list: async () => [], lowStock: async () => [] },
  quotesApi: { list: async () => [] },
  registersApi: { list: async () => [] },
  servicesApi: { list: async () => [] },
  reportsApi: { salesSummary, salesByDay: async () => [] },
}));
vi.mock('@/hooks/queries', () => ({
  useSettings: () => ({ data: { timezone: 'America/Los_Angeles' }, isLoading: false }),
}));
vi.mock('@/components/AdminLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const { default: Dashboard } = await import('../admin/Dashboard');

describe('Dashboard today', () => {
  it('asks the server for period=today rather than a store date', async () => {
    render(<Dashboard />);

    await waitFor(() => expect(salesSummary).toHaveBeenCalledWith({ period: 'today' }));
  });
});
