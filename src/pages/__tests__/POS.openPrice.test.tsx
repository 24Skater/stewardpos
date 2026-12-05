import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { Product } from '@/lib/api';

/**
 * Yard sale mode: an open-price item opens the amount pad on a register that may
 * ring it, is hidden everywhere else, and its keyed amount travels as
 * `openPriceCents`. Setup follows POS.taxExempt.test.tsx.
 */

vi.mock('@/lib/register-device', () => ({
  getSelectedRegisterId: () => 'reg-1',
  setSelectedRegisterId: vi.fn(),
  clearSelectedRegisterId: vi.fn(),
  subscribeToSelectedRegisterId: () => () => {},
  getDeviceToken: () => null,
  setDeviceToken: vi.fn(),
  clearDeviceToken: vi.fn(),
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn(), dismiss: vi.fn(), toasts: [] }),
}));

const variant = (id: string, productId: string) => ({ id, productId, priceDelta: 0, enabled: true, stock: 50 });
const PRODUCTS = [
  { id: 'p1', name: 'Blue Shirt', category: 'Apparel', basePrice: 20, variants: [variant('v1', 'p1')] },
  { id: 'p2', name: 'Item', category: 'Yard sale', basePrice: 0, openPrice: true, variants: [variant('v2', 'p2')] },
] as unknown as Product[];

const settingsQuery: { data: Record<string, unknown> } = { data: {} };
const registerQuery: { data: Record<string, unknown> | undefined } = { data: undefined };
const mutateAsync = vi.fn();

vi.mock('@/hooks/queries', () => ({
  useProducts: () => ({ data: PRODUCTS, isPending: false, isError: false, error: null, refetch: vi.fn() }),
  useSettings: () => settingsQuery,
  useCreateOrder: () => ({ mutateAsync, isPending: false }),
  useOpenCampaigns: () => ({ data: undefined }),
  useRegisters: () => ({ data: [], isLoading: false, isError: false }),
  useRegister: () => registerQuery,
  useCurrentShift: () => ({ data: undefined, isPending: false }),
  useEndShift: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useEffectiveQuickKeys: () => ({
    data: [
      { id: 'k1', registerId: null, productId: 'p2', position: 1 },
      { id: 'k0', registerId: null, productId: 'p1', position: 0 },
    ],
    isPending: false,
    isError: false,
  }),
}));

vi.mock('@/hooks/queries/useSession', () => ({
  useSession: () => ({ data: undefined }),
  useInvalidateSession: () => vi.fn(),
}));

const quote = vi.fn();

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    discountsApi: { types: { listForPos: async () => [] }, promos: { validate: vi.fn() } },
    ordersApi: { quote: (b: unknown) => quote(b), list: vi.fn(async () => []), get: vi.fn() },
    storeCreditsApi: { get: vi.fn() },
    terminalApi: { charge: vi.fn(), status: vi.fn(), cancel: vi.fn() },
    drawerApi: { current: vi.fn(async () => null), open: vi.fn(), close: vi.fn() },
    returnsApi: { create: vi.fn(), list: vi.fn(async () => []) },
    adminApi: { settings: { get: vi.fn(async () => ({})) } },
  };
});

const POS = (await import('../POS')).default;

function renderRegister() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <POS />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const keyIn = (...keys: string[]) => keys.forEach((k) => fireEvent.click(screen.getByRole('button', { name: k })));

beforeEach(() => {
  vi.clearAllMocks();
  settingsQuery.data = { storeName: 'Shop', taxRateDefault: 0, config: {}, features: { openPrice: true } };
  registerQuery.data = { id: 'reg-1', allowOpenPrice: true };
  quote.mockResolvedValue({ subtotal: 5, discountTotal: 0, taxTotal: 0, total: 5 });
  mutateAsync.mockResolvedValue({ id: 'o1', subtotal: 5, discountTotal: 0, taxTotal: 0, total: 5, items: [] });
});

describe('POS open price', () => {
  it('opens the amount pad, adds the keyed price, and quotes it as openPriceCents', async () => {
    renderRegister();
    fireEvent.click(await screen.findByRole('button', { name: /^Item\b/ }));

    const pad = await screen.findByRole('dialog');
    keyIn('2', '5', '0');
    fireEvent.click(within(pad).getByRole('button', { name: 'Add' }));

    await waitFor(() =>
      expect(quote).toHaveBeenLastCalledWith(
        expect.objectContaining({ items: [expect.objectContaining({ productId: 'p2', quantity: 1, openPriceCents: 250 })] })
      )
    );
    expect(screen.getAllByText('$2.50').length).toBeGreaterThan(0);
  });

  it('keeps two prices of the same item on separate lines, and merges the same price', async () => {
    renderRegister();
    for (const digits of [['2', '5', '0'], ['5', '0', '0'], ['2', '5', '0']]) {
      fireEvent.click(await screen.findByRole('button', { name: /^Item\b/ }));
      keyIn(...digits);
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    }

    await waitFor(() =>
      expect(quote).toHaveBeenLastCalledWith(
        expect.objectContaining({
          items: [
            expect.objectContaining({ openPriceCents: 250, quantity: 2 }),
            expect.objectContaining({ openPriceCents: 500, quantity: 1 }),
          ],
        })
      )
    );
  });

  it('sends openPriceCents on the order', async () => {
    renderRegister();
    fireEvent.click(await screen.findByRole('button', { name: /^Item\b/ }));
    keyIn('7', '5');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add' }));
    fireEvent.click(await screen.findByRole('button', { name: /checkout/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Cash/ }));
    fireEvent.click(await screen.findByRole('button', { name: /complete/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(mutateAsync.mock.calls[0][0].body.items[0]).toMatchObject({ productId: 'p2', openPriceCents: 75 });
  });

  it('hides open-price items on a register without the flag, and when the feature is off', async () => {
    registerQuery.data = { id: 'reg-1', allowOpenPrice: false };
    const { unmount } = renderRegister();
    await screen.findByRole('button', { name: /^Blue Shirt\b/ });
    expect(screen.queryByRole('button', { name: /^Item\b/ })).not.toBeInTheDocument();
    expect(screen.queryByText('+ Item')).not.toBeInTheDocument();
    unmount();

    registerQuery.data = { id: 'reg-1', allowOpenPrice: true };
    settingsQuery.data = { storeName: 'Shop', taxRateDefault: 0, config: {}, features: {} };
    renderRegister();
    await screen.findByRole('button', { name: /^Blue Shirt\b/ });
    expect(screen.queryByRole('button', { name: /^Item\b/ })).not.toBeInTheDocument();
  });

  it('offers a generic Item key that opens the pad', async () => {
    renderRegister();
    fireEvent.click(await screen.findByText('+ Item'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('shows the quick-key grid in saved order', async () => {
    renderRegister();
    fireEvent.click(await screen.findByRole('button', { name: 'Quick keys' }));

    const grid = await screen.findByTestId('quick-key-grid');
    expect(within(grid).getAllByRole('button').map((b) => b.querySelector('span')?.textContent)).toEqual(['Blue Shirt', 'Item']);
    fireEvent.click(within(grid).getByRole('button', { name: /Item/ }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});
