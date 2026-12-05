import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { CreateOrderRequest, Product } from '@/lib/api';

/**
 * A donation on the register: the action only exists when the feature is on and there is a sale,
 * one donation replaces another, it posts an amount and nothing else, and it clears after the sale.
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
    basePrice: 4.35,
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

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    giftCardsApi: { lookup: vi.fn(), reload: vi.fn(), void: vi.fn() },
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
const settingsWith = (config: Record<string, unknown> = {}, features: Record<string, boolean> = { donations: true }) => ({
  storeName: 'Corner Store',
  taxRateDefault: 0,
  features,
  config,
});

/** The server's quote: the latte at $4.35 plus whatever donation was asked for, untaxed. */
const echoQuote = (body: { donation?: { amountCents: number } }) => {
  const total = 4.35 + (body.donation?.amountCents ?? 0) / 100;
  return Promise.resolve({ subtotal: total, discountTotal: 0, taxTotal: 0, total, tip: 0 });
};

beforeEach(() => {
  vi.clearAllMocks();
  settingsQuery.data = settingsWith();
  session.data = undefined;
  quote.mockImplementation(echoQuote);
  mutateAsync.mockResolvedValue({ id: 'order-1', subtotal: 9.35, discountTotal: 0, taxTotal: 0, total: 9.35, items: [] });
});

const addLatte = async () => fireEvent.click(await screen.findByRole('button', { name: /^Latte\b/ }));
const openDonation = async () => fireEvent.click(await screen.findByRole('button', { name: /^(Add )?donation$/i }));

describe('donations on the register', () => {
  it('shows no donation action when the feature is off', async () => {
    settingsQuery.data = settingsWith({}, {});
    renderRegister();
    await addLatte();
    expect(screen.queryByRole('button', { name: /donation/i })).not.toBeInTheDocument();
  });

  it('is enabled on an empty cart so a donation can stand alone', async () => {
    renderRegister();
    expect(await screen.findByRole('button', { name: /add donation/i })).toBeEnabled();
  });

  it('pays a donation-only sale: the cart shows only the donation, Checkout is on, and no items are posted (T-72)', async () => {
    quote.mockImplementation((body: { donation?: { amountCents: number } }) => {
      const total = (body.donation?.amountCents ?? 0) / 100;
      return Promise.resolve({ subtotal: total, discountTotal: 0, taxTotal: 0, total, tip: 0 });
    });
    renderRegister();
    expect(screen.queryByRole('button', { name: /checkout/i })).toBeDisabled();
    await openDonation();
    fireEvent.click(screen.getByRole('button', { name: '$5.00' }));
    await screen.findByRole('button', { name: 'Remove the $5.00 donation from the order' });
    expect(screen.queryByRole('button', { name: /^Latte\b/ })).toBeTruthy(); // the grid is still there; the cart has no latte
    expect(screen.queryByText('Latte', { selector: 'h4' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /checkout/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());

    expect(sentBody().items).toEqual([]);
    expect(sentBody().donation).toEqual({ amountCents: 500 });
  });

  it('adds a preset donation as its own cart line and asks the server to price it', async () => {
    renderRegister();
    await addLatte();
    await openDonation();
    fireEvent.click(screen.getByRole('button', { name: '$5.00' }));

    expect(await screen.findByRole('button', { name: 'Remove the $5.00 donation from the order' })).toBeInTheDocument();
    await waitFor(() => expect(quote.mock.calls.at(-1)?.[0]).toMatchObject({ donation: { amountCents: 500 } }));
  });

  it('offers the admin presets and a round-up to the next dollar', async () => {
    settingsQuery.data = settingsWith({ donationPresetsCents: [200, 300] });
    renderRegister();
    await addLatte();
    await waitFor(() => expect(quote).toHaveBeenCalled());
    await openDonation();
    expect(screen.getByRole('button', { name: '$2.00' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '$10.00' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Round up ($0.65)' }));
    expect(await screen.findByRole('button', { name: 'Remove the $0.65 donation from the order' })).toBeInTheDocument();
  });

  it('replaces the donation when another is chosen, and removes it on request', async () => {
    renderRegister();
    await addLatte();
    await openDonation();
    fireEvent.click(screen.getByRole('button', { name: '$1.00' }));
    await screen.findByRole('button', { name: 'Remove the $1.00 donation from the order' });

    await openDonation();
    fireEvent.click(screen.getByRole('button', { name: '$10.00' }));
    expect(await screen.findByRole('button', { name: 'Remove the $10.00 donation from the order' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove the $1.00 donation from the order' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove the $10.00 donation from the order' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /donation from the order/ })).not.toBeInTheDocument());
  });

  it('posts the amount only with the sale, and clears it afterwards', async () => {
    renderRegister();
    await addLatte();
    await openDonation();
    fireEvent.click(screen.getByRole('button', { name: '$5.00' }));
    await screen.findByRole('button', { name: 'Remove the $5.00 donation from the order' });

    fireEvent.click(screen.getByRole('button', { name: /checkout/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());

    expect(sentBody().donation).toEqual({ amountCents: 500 });
    expect(sentBody().items).toHaveLength(1);
    expect(sentBody().items[0]).not.toHaveProperty('donation');
    await waitFor(() => expect(screen.queryByRole('button', { name: /donation from the order/ })).not.toBeInTheDocument());
  });

  it('sends no donation field when there is none', async () => {
    renderRegister();
    await addLatte();
    fireEvent.click(screen.getByRole('button', { name: /checkout/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(sentBody()).not.toHaveProperty('donation');
  });
});
