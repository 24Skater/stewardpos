import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { CreateOrderRequest, Product } from '@/lib/api';

/**
 * Products with modifier groups on the register: the picker gates the add, lines with different
 * options stay separate, and the ids and note reach the quote and the order.
 *
 * Setup follows POS.render.test.tsx — the query hooks and the network members
 * of `@/lib/api` are stubbed, `register-math` stays real, because the figures
 * on screen are the thing under test. A register id is selected (so the
 * supervisor-override prompt can mount) but no device token is paired, so the
 * shift/lock-screen gate stays off; POS.lockScreen.test.tsx covers that.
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

vi.mock('@/components/register/OverridePrompt', () => ({
  default: ({
    description,
    onGranted,
    onOpenChange,
  }: {
    description: string;
    onGranted: (grant: { token: string }) => void;
    onOpenChange: (open: boolean) => void;
  }) => (
    <div data-testid="override-prompt">
      {description}
      <button onClick={() => onGranted({ token: 'grant-tok' })}>Grant</button>
      <button onClick={() => onOpenChange(false)}>Deny</button>
    </div>
  ),
}));

const toastSpy = vi.fn();
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: toastSpy, dismiss: vi.fn(), toasts: [] }),
}));

function variant(over: Record<string, unknown>) {
  return { productId: 'x', priceDelta: 0, enabled: true, stock: 5, ...over };
}

const PRODUCTS = [
  {
    id: 'p1',
    name: 'Latte',
    category: 'Drinks',
    basePrice: 4,
    hasModifiers: true,
    variants: [variant({ id: 'v1', stock: 50 })],
  },
  {
    id: 'p2',
    name: 'Scone',
    category: 'Food',
    basePrice: 3,
    soldOut: true,
    variants: [variant({ id: 'v2', stock: 50 })],
  },
] as unknown as Product[];

const GROUPS = [
  {
    groupId: 'g1',
    name: 'Milk',
    sortOrder: 0,
    minSelections: 1,
    maxSelections: 1,
    isRequired: true,
    options: [
      { id: 'o-whole', groupId: 'g1', name: 'Whole', priceDelta: 0, sortOrder: 0, isDefault: false, soldOut: false },
      { id: 'o-oat', groupId: 'g1', name: 'Oat', priceDelta: 0.5, sortOrder: 1, isDefault: false, soldOut: false },
    ],
  },
];

const productsQuery = { data: PRODUCTS, isPending: false, isError: false, error: null, refetch: vi.fn() };
const settingsQuery = { data: { storeName: 'Corner Store', taxRateDefault: 0.1, logoUrl: null, config: {} } };
const mutateAsync = vi.fn();

vi.mock('@/hooks/queries', () => ({
  useProducts: () => productsQuery,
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
const getProduct = vi.fn();

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    discountsApi: { types: { listForPos: async () => [] }, promos: { validate: vi.fn() } },
    ordersApi: { quote: (b: unknown) => quote(b), list: vi.fn(async () => []), get: vi.fn() },
    productsApi: { get: (id: string) => getProduct(id) },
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

const tile = (name: string) => screen.findByRole('button', { name: new RegExp(`^${name}\\b`) });

async function addOatLatte(note?: string) {
  fireEvent.click(await tile('Latte'));
  fireEvent.click(await screen.findByRole('button', { name: /^Oat/ }));
  if (note) fireEvent.change(screen.getByLabelText('Note'), { target: { value: note } });
  fireEvent.click(screen.getByRole('button', { name: /add to cart/i }));
}

beforeEach(() => {
  vi.clearAllMocks();
  getProduct.mockResolvedValue({ ...PRODUCTS[0], modifierGroups: GROUPS });
  mutateAsync.mockResolvedValue({ id: 'order-1', subtotal: 4.5, discountTotal: 0, taxTotal: 0, total: 4.5, items: [] });
});

describe('modifiers on the register', () => {
  it('holds the product until a required option is chosen, then shows options and note in the cart', async () => {
    renderRegister();
    fireEvent.click(await tile('Latte'));

    const add = await screen.findByRole('button', { name: /add to cart/i });
    expect(add).toBeDisabled();
    expect(screen.queryByRole('button', { name: /^Remove Latte/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Oat/ }));
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'extra hot' } });
    fireEvent.click(add);

    expect(await screen.findByRole('button', { name: 'Remove Latte from the order' })).toBeInTheDocument();
    expect(screen.getAllByText(/^Oat/).length).toBeGreaterThan(0);
    expect(screen.getByText('Note: extra hot')).toBeInTheDocument();
  });

  it('sends the option ids and note to the quote', async () => {
    renderRegister();
    await addOatLatte('extra hot');

    await waitFor(() => expect(quote).toHaveBeenCalled());
    expect(quote.mock.calls.at(-1)?.[0].items).toEqual([
      { productId: 'p1', variantId: 'v1', quantity: 1, notes: 'extra hot', modifierOptionIds: ['o-oat'] },
    ]);
  });

  it('sends the option ids and note when the sale is completed', async () => {
    renderRegister();
    await addOatLatte('extra hot');
    fireEvent.click(screen.getByRole('button', { name: /checkout/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /complete sale/i }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const item = (mutateAsync.mock.calls[0][0] as { body: CreateOrderRequest }).body.items[0];
    expect(item).toMatchObject({ productId: 'p1', notes: 'extra hot', modifierOptionIds: ['o-oat'] });
  });

  it('keeps the same product with different options as separate lines', async () => {
    renderRegister();
    await addOatLatte();
    await addOatLatte('extra hot');

    expect(await screen.findAllByRole('button', { name: 'Remove Latte from the order' })).toHaveLength(2);
  });

  it('merges identical lines', async () => {
    renderRegister();
    await addOatLatte();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove Latte from the order' })).toBeInTheDocument());
    await addOatLatte();

    await waitFor(() => expect(screen.getAllByText('2').length).toBeGreaterThan(0));
    expect(screen.getAllByRole('button', { name: 'Remove Latte from the order' })).toHaveLength(1);
  });

  it('refuses a sold-out product', async () => {
    renderRegister();
    fireEvent.click(await tile('Scone'));

    expect(await screen.findByRole('button', { name: /^Scone\b/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remove Scone/ })).not.toBeInTheDocument();
  });
});

describe('modifiers with no connection', () => {
  it('says the options are not saved when the product cannot be loaded offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    getProduct.mockRejectedValue(new TypeError('Failed to fetch'));
    renderRegister();

    fireEvent.click(await tile('Latte'));

    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Could not load options', description: expect.stringMatching(/offline/) })
      )
    );
    expect(screen.queryByRole('button', { name: /^Remove Latte/ })).not.toBeInTheDocument();
    vi.restoreAllMocks();
  });
});
