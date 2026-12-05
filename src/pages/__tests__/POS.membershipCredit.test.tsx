import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { CreateOrderRequest, Product } from '@/lib/api';

/** Membership credit as a tender at the register. Setup follows POS.loyalty.test.tsx. */

vi.mock('@/lib/register-device', () => ({
  getSelectedRegisterId: () => 'reg-1',
  setSelectedRegisterId: vi.fn(),
  clearSelectedRegisterId: vi.fn(),
  subscribeToSelectedRegisterId: () => () => {},
  getDeviceToken: () => null,
  setDeviceToken: vi.fn(),
  clearDeviceToken: vi.fn(),
}));

vi.mock('@/components/register/OverridePrompt', () => ({ default: () => null }));

const toastSpy = vi.fn();
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: toastSpy, dismiss: vi.fn(), toasts: [] }),
}));

const PRODUCTS = [
  {
    id: 'p1',
    name: 'Latte',
    category: 'Drinks',
    basePrice: 4,
    variants: [{ id: 'v1', productId: 'p1', priceDelta: 0, enabled: true, stock: 50 }],
  },
] as unknown as Product[];

const productsQuery = { data: PRODUCTS, isPending: false, isError: false, error: null, refetch: vi.fn() };
const settingsQuery = { data: {} as Record<string, unknown> };
const mutateAsync = vi.fn();

vi.mock('@/hooks/queries', () => ({
  useProducts: () => productsQuery,
  useSettings: () => settingsQuery,
  useCreateOrder: () => ({ mutateAsync, reset: vi.fn(), isPending: false }),
  useOpenCampaigns: () => ({ data: undefined }),
  useRegisters: () => ({ data: [], isLoading: false, isError: false }),
  useRegister: () => ({ data: undefined }),
  useCurrentShift: () => ({ data: undefined, isPending: false }),
  useEndShift: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/queries/useSession', () => ({
  useSession: () => ({ data: undefined }),
  useInvalidateSession: () => vi.fn(),
}));

const membership = vi.fn();

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    customersApi: {
      list: async () => [{ id: 'c1', name: 'Ada Lovelace', email: 'ada@example.com' }],
      membership: (id: string) => membership(id),
    },
    discountsApi: { types: { listForPos: async () => [] }, promos: { validate: vi.fn() } },
    ordersApi: { quote: vi.fn(async () => undefined), list: vi.fn(async () => []), get: vi.fn() },
    productsApi: { get: vi.fn() },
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

const sentBody = () => (mutateAsync.mock.calls[0][0] as { body: CreateOrderRequest }).body;

beforeEach(() => {
  vi.clearAllMocks();
  settingsQuery.data = { storeName: 'Corner Store', taxRateDefault: 0, features: {}, config: {} };
  membership.mockResolvedValue({ planName: 'Gold', creditCents: 1000 });
  mutateAsync.mockResolvedValue({ id: 'order-1', subtotal: 4, discountTotal: 0, taxTotal: 0, total: 4, items: [] });
});

async function pickCustomer() {
  fireEvent.click(await screen.findByRole('button', { name: /^Latte\b/ }));
  fireEvent.click(screen.getByRole('button', { name: /checkout/i }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.mouseDown(within(dialog).getByRole('tab', { name: /customer/i }));
  fireEvent.change(await within(dialog).findByPlaceholderText(/search name, email or phone/i), { target: { value: 'ada' } });
  fireEvent.click(await within(dialog).findByRole('button', { name: /ada lovelace/i }));
  return dialog;
}

describe('membership credit tender', () => {
  it('is hidden without a membership', async () => {
    membership.mockResolvedValue(null);
    renderRegister();
    const dialog = await pickCustomer();
    await waitFor(() => expect(membership).toHaveBeenCalledWith('c1'));
    expect(within(dialog).queryByText('Membership credit')).not.toBeInTheDocument();
  });

  it('is hidden when the credit is zero', async () => {
    membership.mockResolvedValue({ planName: 'Gold', creditCents: 0 });
    renderRegister();
    const dialog = await pickCustomer();
    await waitFor(() => expect(membership).toHaveBeenCalledWith('c1'));
    expect(within(dialog).queryByText('Membership credit')).not.toBeInTheDocument();
  });

  it('is capped at the balance and splits with cash', async () => {
    membership.mockResolvedValue({ planName: 'Gold', creditCents: 150 });
    renderRegister();
    const dialog = await pickCustomer();
    fireEvent.click(await within(dialog).findByTestId('toggle-membership-credit'));
    expect(within(dialog).getByText(/\$1\.50 applied/)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(sentBody().payments).toEqual([
      { method: 'membership_credit', amount: 1.5 },
      { method: 'cash', amount: 2.5 },
    ]);
  });

  it('is capped at the amount due when the balance is larger', async () => {
    renderRegister();
    const dialog = await pickCustomer();
    fireEvent.click(await within(dialog).findByTestId('toggle-membership-credit'));
    fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(sentBody().payments).toEqual([{ method: 'membership_credit', amount: 4 }]);
  });

  it('shows the server overdraw error', async () => {
    mutateAsync.mockRejectedValue(new Error('Membership credit is more than the balance'));
    renderRegister();
    const dialog = await pickCustomer();
    fireEvent.click(await within(dialog).findByTestId('toggle-membership-credit'));
    fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ description: 'Membership credit is more than the balance', variant: 'destructive' })
      )
    );
  });
});
