import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { CreateOrderRequest, Product } from '@/lib/api';

/**
 * Gift cards on the register: selling posts an amount (never a price), a card is a tender that
 * splits with cash, a lockout reads clearly, and everything is hidden when the feature is off.
 * Setup follows POS.modifiers.test.tsx.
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
    giftCardsApi: { lookup: (code: string) => lookup(code), reload: vi.fn(), void: vi.fn() },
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

const sentBody = () => (mutateAsync.mock.calls[0][0] as { body: CreateOrderRequest }).body;
const settingsWith = (config: Record<string, unknown> = {}) => ({
  storeName: 'Corner Store',
  taxRateDefault: 0,
  features: { giftCards: true },
  config,
});

beforeEach(() => {
  vi.clearAllMocks();
  settingsQuery.data = settingsWith();
  session.data = undefined;
  quote.mockResolvedValue(undefined);
  mutateAsync.mockResolvedValue({ id: 'order-1', subtotal: 25, discountTotal: 0, taxTotal: 0, total: 25, items: [] });
});

async function checkout() {
  fireEvent.click(screen.getByRole('button', { name: /checkout/i }));
  return screen.findByRole('dialog');
}

describe('gift cards on the register', () => {
  it('shows nothing gift-card related when the feature is off', async () => {
    settingsQuery.data = { ...settingsWith(), features: {} };
    renderRegister();
    await screen.findByRole('button', { name: /^Latte\b/ });
    expect(screen.queryByRole('button', { name: /gift card/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /balance/i })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /^Latte\b/ }));
    const dialog = await checkout();
    expect(within(dialog).queryByLabelText(/gift card/i)).not.toBeInTheDocument();
  });

  it('sells a preset card by posting its amount, never a price in items, and shows the code once', async () => {
    settingsQuery.data = settingsWith({ giftCardPresetsCents: [2500, 7500] });
    mutateAsync.mockResolvedValue({
      id: 'order-1', subtotal: 25, discountTotal: 0, taxTotal: 0, total: 25, items: [],
      giftCardsIssued: [{ id: 'gc1', last4: 'WXYZ', code: 'ABCD-EFGH-JKMN-WXYZ', amountCents: 2500, expiresAt: null }],
    });
    renderRegister();
    fireEvent.click(await screen.findByRole('button', { name: /^Gift card$/ }));
    expect(screen.getByRole('button', { name: '$75.00' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '$25.00' }));
    expect(await screen.findByRole('button', { name: 'Remove the $25.00 gift card from the order' })).toBeInTheDocument();

    await waitFor(() => expect(quote).toHaveBeenCalled());
    expect(quote.mock.calls.at(-1)?.[0]).toMatchObject({ items: [], giftCards: [{ amountCents: 2500 }] });

    const dialog = await checkout();
    fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());

    const body = sentBody();
    expect(body.giftCards).toEqual([{ amountCents: 2500 }]);
    expect(body.items).toEqual([]);
    expect(await screen.findByTestId('gift-card-code')).toHaveTextContent('ABCD-EFGH-JKMN-WXYZ');
    expect(reset).toHaveBeenCalled();
    expect(window.localStorage.length === 0 || !JSON.stringify({ ...window.localStorage }).includes('ABCD-EFGH')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByTestId('gift-card-code')).not.toBeInTheDocument());
  });

  it('keys a custom amount with the pad', async () => {
    renderRegister();
    fireEvent.click(await screen.findByRole('button', { name: /^Gift card$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Custom amount' }));
    for (const key of ['1', '2', '5', '0']) fireEvent.click(await screen.findByRole('button', { name: key }));
    fireEvent.click(screen.getByRole('button', { name: /confirm|add|ok/i }));
    expect(await screen.findByRole('button', { name: 'Remove the $12.50 gift card from the order' })).toBeInTheDocument();
  });

  it('pays part with a gift card and the rest with cash, sending the code as the tender reference', async () => {
    lookup.mockResolvedValue({ id: 'gc1', last4: 'WXYZ', status: 'active', balanceCents: 150, expiresAt: null });
    mutateAsync.mockResolvedValue({ id: 'order-2', subtotal: 4, discountTotal: 0, taxTotal: 0, total: 4, items: [] });
    renderRegister();
    fireEvent.click(await screen.findByRole('button', { name: /^Latte\b/ }));
    const dialog = await checkout();

    fireEvent.change(within(dialog).getByLabelText('Gift Card'), { target: { value: 'abcd-efgh' } });
    fireEvent.click(within(dialog).getByTestId('apply-gift-card'));
    expect(await within(dialog).findByText('Card ending WXYZ')).toBeInTheDocument();
    expect(lookup).toHaveBeenCalledWith('ABCD-EFGH');
    expect(within(dialog).getByText(/\$1\.50 applied/)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(sentBody().payments).toEqual([
      { method: 'gift_card', amount: 1.5, reference: 'ABCD-EFGH' },
      { method: 'cash', amount: 2.5 },
    ]);
  });

  it('shows a clear message when the lookup is locked out', async () => {
    lookup.mockRejectedValue(
      new ApiClientError(429, 'Too many incorrect gift card codes.', undefined, {
        code: 'GIFT_CARD_LOCKED',
        data: { retryAfterSeconds: 600 },
      })
    );
    renderRegister();
    fireEvent.click(await screen.findByRole('button', { name: /^Latte\b/ }));
    const dialog = await checkout();
    fireEvent.change(within(dialog).getByLabelText('Gift Card'), { target: { value: 'WRONG' } });
    fireEvent.click(within(dialog).getByTestId('apply-gift-card'));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Too many wrong gift card codes.*10 minutes/);
  });

  it('refuses a card that is not active', async () => {
    lookup.mockResolvedValue({ id: 'gc1', last4: 'WXYZ', status: 'void', balanceCents: 0, expiresAt: null });
    renderRegister();
    fireEvent.click(await screen.findByRole('button', { name: /^Latte\b/ }));
    const dialog = await checkout();
    fireEvent.change(within(dialog).getByLabelText('Gift Card'), { target: { value: 'CODE' } });
    fireEvent.click(within(dialog).getByTestId('apply-gift-card'));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('That gift card is void.');
  });
});
