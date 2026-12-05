import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { CreateOrderRequest, Product } from '@/lib/api';

/**
 * What the register shows for tax is the server's quote, and a tax-exempt sale
 * carries its certificate to both the quote and the order. Setup follows
 * POS.checkout.test.tsx.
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

const PRODUCTS = [
  {
    id: 'p1',
    name: 'Blue Shirt',
    category: 'Apparel',
    basePrice: 20,
    variants: [{ id: 'v1', productId: 'p1', size: 'M', color: 'Blue', priceDelta: 0, enabled: true, stock: 5 }],
  },
] as unknown as Product[];

const settingsQuery: { data: Record<string, unknown> } = { data: {} };
const mutateAsync = vi.fn();

vi.mock('@/hooks/queries', () => ({
  useProducts: () => ({ data: PRODUCTS, isPending: false, isError: false, error: null, refetch: vi.fn() }),
  useSettings: () => settingsQuery,
  useCreateOrder: () => ({ mutateAsync, isPending: false }),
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

async function ringShirt() {
  fireEvent.click(await screen.findByRole('button', { name: /^Blue Shirt\b/ }));
  fireEvent.click(screen.getByRole('button', { name: /checkout/i }));
  return screen.findByRole('dialog');
}

beforeEach(() => {
  vi.clearAllMocks();
  settingsQuery.data = { storeName: 'Shop', taxRateDefault: 0.1, config: {}, features: { taxExemption: true } };
  quote.mockImplementation(async (body: { taxExemption?: unknown }) =>
    body.taxExemption
      ? { subtotal: 20, discountTotal: 0, taxTotal: 0, total: 20 }
      : { subtotal: 20, discountTotal: 0, taxTotal: 1.65, total: 21.65 }
  );
  mutateAsync.mockResolvedValue({ id: 'o1', subtotal: 20, discountTotal: 0, taxTotal: 0, total: 20, items: [] });
});

describe('POS tax display', () => {
  it('shows the tax the server quoted, not the legacy settings rate', async () => {
    renderRegister();
    const dialog = await ringShirt();

    // The settings rate (10%) would say $2.00; the quote says $1.65.
    expect(await within(dialog).findByText('$1.65')).toBeInTheDocument();
    expect(within(dialog).getByText('$21.65')).toBeInTheDocument();
  });

  it('sends the certificate with the quote and the order, and shows no tax', async () => {
    renderRegister();
    const dialog = await ringShirt();

    fireEvent.click(within(dialog).getByTestId('tax-exempt'));
    fireEvent.change(await screen.findByLabelText('Certificate number'), { target: { value: 'EX-77' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply exemption' }));

    await waitFor(() =>
      expect(quote).toHaveBeenLastCalledWith(
        expect.objectContaining({ taxExemption: { certificateNumber: 'EX-77' } })
      )
    );
    expect(await within(dialog).findByText('Tax exempt (EX-77)')).toBeInTheDocument();
    expect(within(dialog).queryByText('$1.65')).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const body = (mutateAsync.mock.calls[0][0] as { body: CreateOrderRequest }).body;
    expect(body.taxExemption).toEqual({ certificateNumber: 'EX-77' });
  });

  it('offers no exempt action while the feature is off', async () => {
    settingsQuery.data = { storeName: 'Shop', taxRateDefault: 0.1, config: {}, features: {} };
    renderRegister();
    const dialog = await ringShirt();

    expect(within(dialog).queryByTestId('tax-exempt')).not.toBeInTheDocument();
  });

  it('falls back to the local figure when the quote fails', async () => {
    quote.mockRejectedValue(new Error('down'));
    renderRegister();
    const dialog = await ringShirt();

    expect(await within(dialog).findByText('$22.00')).toBeInTheDocument();
  });
});
