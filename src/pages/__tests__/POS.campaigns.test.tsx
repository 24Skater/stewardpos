import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { CreateOrderRequest, Product } from '@/lib/api';

/**
 * The campaign picker on the payment screen (T-70): it only shows when the register has open campaigns,
 * starts on the register's default, lets the cashier change or clear it, posts the choice explicitly (so
 * a queued offline sale keeps it). Setup follows POS.donations.test.tsx.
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

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn(), dismiss: vi.fn(), toasts: [] }),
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
const settingsQuery = { data: { storeName: 'Corner Store', taxRateDefault: 0, features: {}, config: {} } as Record<string, unknown> };
const openCampaigns = {
  data: undefined as undefined | { campaigns: Array<{ id: string; name: string }>; defaultCampaignId: string | null },
};
const mutateAsync = vi.fn();
const reset = vi.fn();

vi.mock('@/hooks/queries', () => ({
  useProducts: () => productsQuery,
  useSettings: () => settingsQuery,
  useCreateOrder: () => ({ mutateAsync, reset, isPending: false }),
  useOpenCampaigns: () => openCampaigns,
  useRegisters: () => ({ data: [], isLoading: false, isError: false }),
  useRegister: () => ({ data: undefined }),
  useCurrentShift: () => ({ data: undefined, isPending: false }),
  useEndShift: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/queries/useSession', () => ({
  useSession: () => ({ data: undefined }),
  useInvalidateSession: () => vi.fn(),
}));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    giftCardsApi: { lookup: vi.fn(), reload: vi.fn(), void: vi.fn() },
    discountsApi: { types: { listForPos: async () => [] }, promos: { validate: vi.fn() } },
    ordersApi: {
      quote: async () => ({ subtotal: 4.35, discountTotal: 0, taxTotal: 0, total: 4.35, tip: 0 }),
      list: vi.fn(async () => []),
      get: vi.fn(),
    },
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

const sentBody = (call = 0) => (mutateAsync.mock.calls[call][0] as { body: CreateOrderRequest }).body;
const BAKE = { id: 'c1', name: 'Bake Sale' };
const YARD = { id: 'c2', name: 'Yard Sale' };

beforeEach(() => {
  vi.clearAllMocks();
  openCampaigns.data = undefined;
  mutateAsync.mockResolvedValue({ id: 'order-1', subtotal: 4.35, discountTotal: 0, taxTotal: 0, total: 4.35, items: [] });
});

async function openPayment() {
  renderRegister();
  fireEvent.click(await screen.findByRole('button', { name: /^Latte\b/ }));
  fireEvent.click(screen.getByRole('button', { name: /checkout/i }));
  return screen.findByRole('dialog');
}
const complete = async (dialog: HTMLElement, call = 0) => {
  fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));
  await waitFor(() => expect(mutateAsync.mock.calls.length).toBeGreaterThan(call));
};

describe('the campaign picker on the payment screen', () => {
  it('is not shown, and nothing is posted, when the register has no open campaigns or they could not be loaded', async () => {
    openCampaigns.data = { campaigns: [], defaultCampaignId: null };
    const dialog = await openPayment();
    expect(within(dialog).queryByLabelText('Campaign')).not.toBeInTheDocument();
    await complete(dialog);
    // Known and empty: an explicit "none", so a queued sale does not pick a default up later.
    expect(sentBody().campaignId).toBeNull();
  });

  it('posts no campaign field at all when the open campaigns are unknown (for example offline)', async () => {
    const dialog = await openPayment();
    expect(within(dialog).queryByLabelText('Campaign')).not.toBeInTheDocument();
    await complete(dialog);
    expect(sentBody()).not.toHaveProperty('campaignId');
  });

  it('starts on the register\'s default and posts it', async () => {
    openCampaigns.data = { campaigns: [BAKE, YARD], defaultCampaignId: 'c1' };
    const dialog = await openPayment();

    const picker = within(dialog).getByLabelText('Campaign');
    expect(picker).toHaveValue('c1');
    expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual(['None', 'Bake Sale', 'Yard Sale']);
    await complete(dialog);

    expect(sentBody().campaignId).toBe('c1');
  });

  it('lets the cashier change it, and then clear it', async () => {
    openCampaigns.data = { campaigns: [BAKE, YARD], defaultCampaignId: 'c1' };
    const dialog = await openPayment();

    fireEvent.change(within(dialog).getByLabelText('Campaign'), { target: { value: 'c2' } });
    await complete(dialog);
    expect(sentBody().campaignId).toBe('c2');
  });

  it('posts an explicit null when the cashier clears the default', async () => {
    openCampaigns.data = { campaigns: [BAKE], defaultCampaignId: 'c1' };
    const dialog = await openPayment();

    fireEvent.change(within(dialog).getByLabelText('Campaign'), { target: { value: '' } });
    await complete(dialog);

    expect(sentBody()).toHaveProperty('campaignId', null);
  });

  it('starts on none when the register has no default', async () => {
    openCampaigns.data = { campaigns: [BAKE, YARD], defaultCampaignId: null };
    const dialog = await openPayment();
    expect(within(dialog).getByLabelText('Campaign')).toHaveValue('');
    fireEvent.change(within(dialog).getByLabelText('Campaign'), { target: { value: 'c2' } });
    await complete(dialog);
    expect(sentBody().campaignId).toBe('c2');
  });
});
