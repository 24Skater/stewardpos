import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const accountingApi = { qboStatus: vi.fn(), qboSaveCredentials: vi.fn(), qboConnect: vi.fn(), qboTest: vi.fn(), qboDisconnect: vi.fn() };
vi.mock('@/lib/api', () => ({ accountingApi }));

const { default: QuickBooksPanel } = await import('../QuickBooksPanel');

const STATUS = {
  redirectUri: 'https://shop.example/api/admin/accounting/qbo/callback',
  clientId: null, secretSaved: false, environment: 'sandbox', connected: false, realmId: null,
};

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <QuickBooksPanel />
    </QueryClientProvider>
  );
}

const assign = vi.fn();

beforeEach(() => {
  Object.values(accountingApi).forEach((fn) => fn.mockReset());
  accountingApi.qboStatus.mockResolvedValue(STATUS);
  window.history.replaceState({}, '', '/admin/accounting');
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, assign, search: '' } });
});

afterEach(() => assign.mockReset());

describe('QuickBooksPanel', () => {
  it('shows the redirect URI and saves the keys, keeping connect disabled until they are saved', async () => {
    accountingApi.qboSaveCredentials.mockResolvedValue({ ...STATUS, clientId: 'cid', secretSaved: true });
    renderPanel();
    expect(await screen.findByText(STATUS.redirectUri)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect to QuickBooks' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save keys' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: ' cid ' } });
    fireEvent.change(screen.getByLabelText('Client secret'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save keys' }));

    await waitFor(() => expect(accountingApi.qboSaveCredentials).toHaveBeenCalledWith({ clientId: 'cid', clientSecret: 'secret', environment: 'sandbox' }));
  });

  it('sends the browser to Intuit on Connect', async () => {
    accountingApi.qboStatus.mockResolvedValue({ ...STATUS, clientId: 'cid', secretSaved: true });
    accountingApi.qboConnect.mockResolvedValue({ authorizeUrl: 'https://appcenter.intuit.com/connect/oauth2?x=1' });
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Connect to QuickBooks' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://appcenter.intuit.com/connect/oauth2?x=1'));
  });

  it('tests and disconnects a connected company', async () => {
    accountingApi.qboStatus.mockResolvedValue({ ...STATUS, clientId: 'cid', secretSaved: true, connected: true, realmId: '1' });
    accountingApi.qboTest.mockResolvedValue({ ok: true, message: 'Connected to Hope Thrift.' });
    accountingApi.qboDisconnect.mockResolvedValue(null);
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('Connected to Hope Thrift.')).toBeInTheDocument();

    accountingApi.qboTest.mockResolvedValue({ ok: false, message: 'Use Connect again.' });
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('Use Connect again.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(accountingApi.qboDisconnect).toHaveBeenCalled());
  });

  it('reports a failed connect and a save error', async () => {
    accountingApi.qboStatus.mockResolvedValue({ ...STATUS, clientId: 'cid', secretSaved: true });
    accountingApi.qboConnect.mockRejectedValue(new Error('nope'));
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Connect to QuickBooks' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('nope');
  });

  it('shows what the callback reported', async () => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, assign, search: '?qbo=error&reason=The+redirect+URI+does+not+match' },
    });
    renderPanel();
    expect(await screen.findByText('The redirect URI does not match')).toBeInTheDocument();
  });

  it('confirms a successful connect', async () => {
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, assign, search: '?qbo=connected' } });
    renderPanel();
    expect(await screen.findByText(/QuickBooks is connected/)).toBeInTheDocument();
  });
});
