import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { CreateOrderRequest, Product } from '@/lib/api';

/**
 * Loyalty on the register: points and Redeem show for the internal provider only, the discount
 * shown is the server quote's figure, and the customer and points are sent with the sale.
 * Setup follows POS.giftCards.test.tsx.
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
const reset = vi.fn();

vi.mock('@/hooks/queries', () => ({
  useProducts: () => productsQuery,
  useSettings: () => settingsQuery,
  useCreateOrder: () => ({ mutateAsync, reset, isPending: false }),
  useOpenCampaigns: () => ({ data: undefined }),
  useRegisters: () => ({ data: [], isLoading: false, isError: false }),
  useRegister: () => ({ data: undefined }),
  useCurrentShift: () => ({ data: undefined, isPending: false }),
  useEndShift: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

const session = { data: undefined as unknown };
vi.mock('@/hooks/queries/useSession', () => ({
  useSession: () => session,
  useInvalidateSession: () => vi.fn(),
}));

const quote = vi.fn();
const lookup = vi.fn();

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    loyaltyApi: { lookup: (id: string) => lookup(id) },
    customersApi: { list: async () => [{ id: 'c1', name: 'Ada Lovelace', email: 'ada@example.com' }] },
    discountsApi: { types: { listForPos: async () => [] }, promos: { validate: vi.fn() } },
    ordersApi: { quote: (b: unknown) => quote(b), list: vi.fn(async () => []), get: vi.fn() },
    productsApi: { get: vi.fn() },
    storeCreditsApi: { get: vi.fn() },
    terminalApi: { charge: vi.fn(), status: vi.fn(), cancel: vi.fn() },
    drawerApi: { current: vi.fn(async () => null), open: vi.fn(), close: vi.fn() },
    returnsApi: { create: vi.fn(), list: vi.fn(async () => []) },
    adminApi: { settings: { get: vi.fn(async () => ({})) } },
  };
});

const { ApiClientError } = await import('@/lib/api-client');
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

const internal = {
  mode: 'internal', enabled: true, points: 500, lifetimePoints: 900, tier: 'standard',
  redemptionRate: 100, minPointsRedemption: 100, externalId: null,
};
const quoted = (discountCents: number, redeem?: number) => ({
  items: [], subtotal: 4, discountTotal: discountCents / 100, taxTotal: 0, total: 4 - discountCents / 100, tip: 0, appliedDiscounts: [],
  loyaltyRedemption: redeem ? { customerId: 'c1', points: redeem, discountCents } : null,
});
const sentBody = () => (mutateAsync.mock.calls[0][0] as { body: CreateOrderRequest }).body;

beforeEach(() => {
  vi.clearAllMocks();
  settingsQuery.data = { storeName: 'Corner Store', taxRateDefault: 0, features: { loyalty: true }, config: {} };
  session.data = undefined;
  lookup.mockResolvedValue(internal);
  quote.mockImplementation(async (b: { loyalty?: { redeemPoints?: number } }) =>
    b.loyalty?.redeemPoints ? quoted(200, b.loyalty.redeemPoints) : quoted(0)
  );
  mutateAsync.mockResolvedValue({ id: 'order-1', subtotal: 4, discountTotal: 2, taxTotal: 0, total: 2, items: [] });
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

describe('loyalty on the register', () => {
  it('shows points, applies the server priced discount line and sends the redemption', async () => {
    renderRegister();
    const dialog = await pickCustomer();
    expect(await within(dialog).findByText('500 points')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText(/points to redeem/i), { target: { value: '200' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Redeem' }));

    expect(await within(dialog).findByText('Redeeming 200 points: -$2.00')).toBeInTheDocument();
    expect(quote.mock.calls.at(-1)?.[0]).toMatchObject({ loyalty: { customerId: 'c1', redeemPoints: 200 } });
    expect(screen.getAllByText('Loyalty points (200)').length).toBeGreaterThan(0);

    fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(sentBody().loyalty).toEqual({ customerId: 'c1', redeemPoints: 200 });
  });

  it('sends the customer without points so the sale still earns', async () => {
    renderRegister();
    const dialog = await pickCustomer();
    await within(dialog).findByText('500 points');
    fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(sentBody().loyalty).toEqual({ customerId: 'c1' });
  });

  it.each([
    ['external', { ...internal, mode: 'external', enabled: false }],
    ['off', { ...internal, mode: 'off', enabled: false }],
  ])('hides points and sends no loyalty when the provider is %s', async (_mode, result) => {
    lookup.mockResolvedValue(result);
    renderRegister();
    const dialog = await pickCustomer();
    await waitFor(() => expect(lookup).toHaveBeenCalled());
    expect(within(dialog).queryByTestId('loyalty-redeem')).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(sentBody()).not.toHaveProperty('loyalty');
  });

  it('does not look anything up when the feature is off', async () => {
    settingsQuery.data = { storeName: 'Corner Store', taxRateDefault: 0, features: {}, config: {} };
    renderRegister();
    const dialog = await pickCustomer();
    expect(lookup).not.toHaveBeenCalled();
    expect(within(dialog).queryByTestId('loyalty-redeem')).not.toBeInTheDocument();
  });

  it('drops a redemption the quote refuses and says why', async () => {
    quote.mockImplementation(async (b: { loyalty?: { redeemPoints?: number } }) => {
      if (b.loyalty?.redeemPoints) throw new ApiClientError(400, 'Not enough loyalty points');
      return quoted(0);
    });
    renderRegister();
    const dialog = await pickCustomer();
    await within(dialog).findByText('500 points');
    fireEvent.change(within(dialog).getByLabelText(/points to redeem/i), { target: { value: '200' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Redeem' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Not enough loyalty points');
    expect(within(dialog).queryByText(/Redeeming/)).not.toBeInTheDocument();
  });

  it('drops the redemption and re-reads the balance when checkout says the points are gone', async () => {
    mutateAsync.mockRejectedValue(new ApiClientError(409, 'Not enough points', undefined, { code: 'LOYALTY_INSUFFICIENT_POINTS' }));
    renderRegister();
    const dialog = await pickCustomer();
    await within(dialog).findByText('500 points');
    fireEvent.change(within(dialog).getByLabelText(/points to redeem/i), { target: { value: '200' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Redeem' }));
    await within(dialog).findByText(/Redeeming 200 points/);
    fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'Points no longer available' })));
    expect(within(dialog).queryByText(/Redeeming 200/)).not.toBeInTheDocument();
    expect(lookup.mock.calls.length).toBeGreaterThan(1);
  });
});
