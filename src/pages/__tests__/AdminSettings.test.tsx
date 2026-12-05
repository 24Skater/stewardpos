import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

/**
 * Store settings: what loads, what a save sends (terminal credentials are
 * write-only — blank means keep), payment-method toggles, terminal tools and the
 * database reset.
 */

const STORED = {
  taxRateDefault: 0.0825,
  storeName: 'Corner Store',
  storeEmail: 'hi@shop.test',
  storePhone: '555',
  timezone: 'UTC',
  config: {
    authMethods: { google: true },
    demoMode: true,
    terminalCredentialsConfigured: true,
    paymentMethods: {
      cash: { enabled: true },
      card: { enabled: true, provider: 'stripe' },
    },
  },
};

const { adminApi, terminalApi } = vi.hoisted(() => ({
  adminApi: { settings: { get: vi.fn(), update: vi.fn() }, resetDatabase: vi.fn() },
  terminalApi: { test: vi.fn(), listReaders: vi.fn() },
}));
vi.mock('@/lib/api', () => ({ adminApi, terminalApi }));

const toastSpy = vi.fn();
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: toastSpy, dismiss: vi.fn(), toasts: [] }),
}));
vi.mock('@/components/AdminLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('@/components/settings/BrandingSettings', () => ({
  default: ({ onChange }: { onChange: (patch: Record<string, unknown>) => void }) => (
    <button onClick={() => onChange({ brandColor: '#123456' })}>Set brand colour</button>
  ),
}));

const { default: AdminSettings } = await import('../admin/AdminSettings');

let client: QueryClient;
function renderPage() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AdminSettings />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const openTab = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
const save = () => fireEvent.click(screen.getByRole('button', { name: /save settings/i }));
const sentPayload = () => adminApi.settings.update.mock.calls[0][0];

beforeEach(() => {
  vi.clearAllMocks();
  adminApi.settings.get.mockResolvedValue(STORED);
  adminApi.settings.update.mockResolvedValue(STORED);
  adminApi.resetDatabase.mockResolvedValue({});
  terminalApi.test.mockResolvedValue({ success: true, message: 'ok' });
  terminalApi.listReaders.mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AdminSettings — general', () => {
  it('loads stored settings into the form', async () => {
    renderPage();

    expect(await screen.findByDisplayValue('Corner Store')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Tax screen' })).toHaveAttribute('href', '/admin/tax');
    expect(screen.getByLabelText('Store Email')).toHaveValue('hi@shop.test');
  });

  it('falls back to defaults when settings cannot be loaded', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    adminApi.settings.get.mockRejectedValue(new Error('Down'));

    renderPage();

    expect(await screen.findByLabelText('Store Name')).toHaveValue('');
    expect(console.warn).toHaveBeenCalled();
  });

  it('saves edits, sends blank terminal credentials as "keep", and refreshes the shared settings query', async () => {
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    fireEvent.change(screen.getByLabelText('Store Name'), { target: { value: 'Corner Shop' } });
    fireEvent.change(screen.getByLabelText('Store Email'), { target: { value: 'new@shop.test' } });
    fireEvent.change(screen.getByLabelText('Store Phone'), { target: { value: '556' } });
    save();

    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({ title: 'Settings saved successfully' }));
    expect(sentPayload()).toMatchObject({
      storeName: 'Corner Shop', storeEmail: 'new@shop.test', storePhone: '556',
      config: { terminalCredentials: {}, demoMode: true, authMethods: { local: true, google: true, oidc: false } },
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: expect.arrayContaining(['settings']) });
  });

  it('reports a failed save', async () => {
    adminApi.settings.update.mockRejectedValue(new Error('Forbidden'));
    renderPage();
    await screen.findByDisplayValue('Corner Store');

    save();

    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'Error saving settings', description: 'Forbidden' }))
    );
  });

  it('reports a non-Error save failure generically', async () => {
    adminApi.settings.update.mockRejectedValue('nope');
    renderPage();
    await screen.findByDisplayValue('Corner Store');

    save();

    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ description: 'Failed to save settings' }))
    );
  });

  it('merges a branding change into what is saved', async () => {
    renderPage();
    await screen.findByDisplayValue('Corner Store');

    openTab('Branding');
    fireEvent.click(await screen.findByRole('button', { name: 'Set brand colour' }));
    save();

    await waitFor(() => expect(adminApi.settings.update).toHaveBeenCalled());
    expect(sentPayload()).toMatchObject({ brandColor: '#123456', storeName: 'Corner Store' });
  });
});

describe('AdminSettings — payments', () => {
  it('toggles cash, and has no Zelle switch: Zelle is a payment type now', async () => {
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Payments');

    fireEvent.click(await screen.findByTestId('cash-toggle'));
    save();
    await waitFor(() => expect(adminApi.settings.update).toHaveBeenCalled());
    expect(sentPayload().config.paymentMethods).toMatchObject({ cash: { enabled: false } });
    expect(sentPayload().config.paymentMethods).not.toHaveProperty('zelle');
    expect(screen.queryByTestId('zelle-toggle')).not.toBeInTheDocument();
    expect(screen.queryByTestId('zelle-destination')).not.toBeInTheDocument();
  });

  it('collects Stripe credentials as typed and says stored keys are never shown', async () => {
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Payments');

    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(screen.getByText(/stored keys are never shown/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: 'sk_live_new' } });
    fireEvent.change(screen.getByLabelText('Terminal Location ID'), { target: { value: 'tml_1' } });
    fireEvent.change(screen.getByLabelText('Reader ID'), { target: { value: 'tmr_1' } });
    save();

    await waitFor(() => expect(adminApi.settings.update).toHaveBeenCalled());
    expect(sentPayload().config.terminalCredentials).toEqual({
      stripeSecretKey: 'sk_live_new', stripeTerminalLocationId: 'tml_1', stripeReaderId: 'tmr_1',
    });
  });

  it('saves the Stripe publishable key and refuses one that is not pk_', async () => {
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Payments');
    await screen.findByText('Saved');
    fireEvent.change(screen.getByLabelText('Publishable Key'), { target: { value: 'sk_live_oops' } });
    save();
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ description: 'The Stripe publishable key must start with pk_' })));
    expect(adminApi.settings.update).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Publishable Key'), { target: { value: 'pk_test_1' } });
    save();
    await waitFor(() => expect(adminApi.settings.update).toHaveBeenCalled());
    expect(sentPayload().config.stripePublishableKey).toBe('pk_test_1');
  });

  it.each([
    ['square', ['Access Token', 'Location ID', 'Device ID'], { squareAccessToken: 'v0', squareLocationId: 'v1', squareDeviceId: 'v2' }],
    ['clover', ['API Token', 'Merchant ID', 'Device ID'], { cloverApiToken: 'v0', cloverMerchantId: 'v1', cloverDeviceId: 'v2' }],
    ['verifone', ['API Key', 'Merchant ID', 'Terminal ID / IP'], { verifoneApiKey: 'v0', verifoneMerchantId: 'v1', verifoneTerminalId: 'v2' }],
    ['dejavoo', ['API Key', 'Merchant ID', 'Terminal ID'], { dejavooApiKey: 'v0', dejavooMerchantId: 'v1', dejavooTerminalId: 'v2' }],
  ])('collects %s credentials', async (provider, labels, expected) => {
    adminApi.settings.get.mockResolvedValue({
      ...STORED,
      config: { ...STORED.config, terminalCredentialsConfigured: false, paymentMethods: { ...STORED.config.paymentMethods, card: { enabled: true, provider } } },
    });
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Payments');

    await screen.findByLabelText(labels[0]);
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    labels.forEach((label, i) => fireEvent.change(screen.getByLabelText(label), { target: { value: `v${i}` } }));
    save();

    await waitFor(() => expect(adminApi.settings.update).toHaveBeenCalled());
    expect(sentPayload().config.terminalCredentials).toEqual(expected);
  });

  it('needs no credentials for the generic provider, and hides card options when card is off', async () => {
    adminApi.settings.get.mockResolvedValue({
      ...STORED,
      config: { ...STORED.config, paymentMethods: { ...STORED.config.paymentMethods, card: { enabled: true, provider: 'generic' } } },
    });
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Payments');

    expect(await screen.findByText(/no credentials required/i)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('card-toggle'));
    expect(screen.queryByTestId('card-provider-select')).not.toBeInTheDocument();
  });

  it('tests the terminal connection and reports either outcome', async () => {
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Payments');

    fireEvent.click(await screen.findByRole('button', { name: 'Test Connection' }));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'Connection successful' })));

    terminalApi.test.mockRejectedValueOnce(new Error('Reader offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Test Connection' }));
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'Connection test failed', description: 'Reader offline' }))
    );

    terminalApi.test.mockRejectedValueOnce('x');
    fireEvent.click(screen.getByRole('button', { name: 'Test Connection' }));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ description: 'Error' })));
  });

  it('reports a failed reader discovery', async () => {
    terminalApi.listReaders.mockRejectedValueOnce(new Error('Bad key')).mockRejectedValueOnce('x');
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Payments');

    fireEvent.click(await screen.findByRole('button', { name: 'Discover Readers' }));
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'Reader discovery failed', description: 'Bad key' }))
    );
    fireEvent.click(screen.getByRole('button', { name: 'Discover Readers' }));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ description: 'Error' })));
  });

  it('finds the readers the server actually returns (an unwrapped array)', async () => {
    terminalApi.listReaders.mockResolvedValue([{ id: 'tmr_9', label: 'Counter', status: 'online' }]);
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Payments');

    fireEvent.click(await screen.findByRole('button', { name: 'Discover Readers' }));

    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({ title: 'Found 1 reader(s)' }), { timeout: 500 });
  });
});

describe('AdminSettings — auth and database', () => {
  it('saves the authentication method switches', async () => {
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Authentication');

    const panel = await screen.findByRole('tabpanel');
    const [local, google, oidc] = within(panel).getAllByRole('switch');
    fireEvent.click(local);
    fireEvent.click(google);
    fireEvent.click(oidc);
    save();

    await waitFor(() => expect(adminApi.settings.update).toHaveBeenCalled());
    expect(sentPayload().config.authMethods).toEqual({ local: false, google: false, oidc: true });
  });

  it('toggles demo mode', async () => {
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Database');

    fireEvent.click(within(await screen.findByRole('tabpanel')).getByRole('switch'));
    save();

    await waitFor(() => expect(adminApi.settings.update).toHaveBeenCalled());
    expect(sentPayload().config.demoMode).toBe(false);
  });

  it('resets the database only after confirming, and reports the outcome', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Database');
    const reset = await screen.findByRole('button', { name: /reset database/i });

    fireEvent.click(reset);
    expect(adminApi.resetDatabase).not.toHaveBeenCalled();

    fireEvent.click(reset);
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({ title: 'Database reset successfully' }));

    adminApi.resetDatabase.mockRejectedValueOnce(new Error('Admins only'));
    fireEvent.click(screen.getByRole('button', { name: /reset database/i }));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ description: 'Admins only' })));
    expect(confirmSpy).toHaveBeenCalledTimes(3);
  });
});

describe('AdminSettings — features', () => {
  it('renders the Features tab and saves a switch', async () => {
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Features');

    const tips = await screen.findByRole('switch', { name: 'Tips' });
    expect(tips).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(tips);
    save();

    await waitFor(() => expect(adminApi.settings.update).toHaveBeenCalled());
    expect(sentPayload().features).toEqual({ tips: true });
  });
});

describe('AdminSettings — custom tip limit', () => {
  const withTips = (config: object = {}) => ({ ...STORED, features: { tips: true }, config: { ...STORED.config, ...config } });

  it('is only offered when tips are on', async () => {
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Features');

    expect(screen.queryByLabelText('Limit')).not.toBeInTheDocument();
  });

  it('defaults to 100 percent of the sale and saves nothing until it is changed', async () => {
    adminApi.settings.get.mockResolvedValue(withTips());
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Features');

    expect(await screen.findByLabelText('Limit')).toHaveValue('percent');
    expect(screen.getByLabelText('Percent of the sale')).toHaveValue(100);
    save();

    await waitFor(() => expect(adminApi.settings.update).toHaveBeenCalled());
    expect(sentPayload().config.tipCustomCap).toBeUndefined();
  });

  it('saves a fixed amount in cents and keeps the other tip settings', async () => {
    adminApi.settings.get.mockResolvedValue(withTips({ tipPresetsBps: [1000], tipAllowCustom: true }));
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Features');

    fireEvent.change(await screen.findByLabelText('Percent of the sale'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('Limit'), { target: { value: 'fixed' } });
    fireEvent.change(screen.getByLabelText('Amount ($)'), { target: { value: '7.25' } });
    save();

    await waitFor(() => expect(adminApi.settings.update).toHaveBeenCalledTimes(1));
    expect(sentPayload().config).toMatchObject({ tipCustomCap: { type: 'fixed', cents: 725 }, tipPresetsBps: [1000], tipAllowCustom: true });
    expect(sentPayload().config.terminalCredentialsConfigured).toBeUndefined();
  });

  it('can remove the limit and shows no amount for it', async () => {
    adminApi.settings.get.mockResolvedValue(withTips({ tipCustomCap: { type: 'percent', bps: 2500 } }));
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Features');
    expect(await screen.findByLabelText('Percent of the sale')).toHaveValue(25);

    fireEvent.change(screen.getByLabelText('Limit'), { target: { value: 'none' } });
    expect(screen.queryByLabelText('Amount ($)')).not.toBeInTheDocument();
    save();

    await waitFor(() => expect(adminApi.settings.update).toHaveBeenCalled());
    expect(sentPayload().config.tipCustomCap).toEqual({ type: 'none' });
  });

  it('keeps a typed percent within the allowed range', async () => {
    adminApi.settings.get.mockResolvedValue(withTips());
    renderPage();
    await screen.findByDisplayValue('Corner Store');
    openTab('Features');

    fireEvent.change(await screen.findByLabelText('Percent of the sale'), { target: { value: '9999' } });
    save();

    await waitFor(() => expect(adminApi.settings.update).toHaveBeenCalled());
    expect(sentPayload().config.tipCustomCap).toEqual({ type: 'percent', bps: 50000 });
  });
});

describe('AdminSettings - time zone', () => {
  it('warns that reports use UTC when the saved zone is not recognised', async () => {
    adminApi.settings.get.mockResolvedValue({ ...STORED, timezone: 'Mars/Olympus' });
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(/Mars\/Olympus.*not recognised.*UTC/);
  });

  it('shows no warning for a real zone', async () => {
    renderPage();
    await screen.findByDisplayValue('Corner Store');

    expect(screen.queryByText(/not recognised/)).not.toBeInTheDocument();
  });

  it('shows the server error when a save is refused for an unknown zone', async () => {
    adminApi.settings.update.mockRejectedValue(new Error('Unknown time zone'));
    renderPage();
    await screen.findByDisplayValue('Corner Store');

    save();

    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'Error saving settings', description: 'Unknown time zone' }))
    );
  });
});
