import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const accountingApi = { mappings: vi.fn(), saveMapping: vi.fn(), deleteMapping: vi.fn(), summary: vi.fn(), journalCsv: vi.fn(), journalFile: vi.fn(), qboStatus: vi.fn().mockResolvedValue({ redirectUri: 'https://x/cb', clientId: null, secretSaved: false, environment: 'sandbox', connected: false, realmId: null }), qboSaveCredentials: vi.fn(), qboConnect: vi.fn(), qboTest: vi.fn(), qboDisconnect: vi.fn() };
vi.mock('@/lib/api', () => ({ accountingApi }));
vi.mock('@/components/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }));

const { default: AdminAccounting } = await import('../admin/AdminAccounting');

const MAPPING = { id: 'm1', sourceKind: 'tender', sourceId: null, accountRef: '1000 Cash' };
const SUMMARY = {
  days: [{ date: '2026-01-15', lines: [], debitCents: 1250, creditCents: 1250 }],
  unmapped: [{ sourceKind: 'tip', sourceId: null, label: 'Tips payable', cents: 300 }],
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AdminAccounting />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  Object.values(accountingApi).forEach((fn) => fn.mockReset());
  accountingApi.qboStatus.mockResolvedValue({ redirectUri: 'https://x/cb', clientId: null, secretSaved: false, environment: 'sandbox', connected: false, realmId: null });
  accountingApi.mappings.mockResolvedValue([MAPPING]);
  accountingApi.summary.mockResolvedValue(SUMMARY);
  accountingApi.saveMapping.mockResolvedValue(MAPPING);
  accountingApi.deleteMapping.mockResolvedValue(null);
});

describe('AdminAccounting', () => {
  it('shows each day, the unmapped warning and the mappings', async () => {
    renderPage();
    expect(await screen.findByText('2026-01-15')).toBeInTheDocument();
    expect(screen.getAllByText('$12.50')).toHaveLength(2);
    expect(await screen.findByText(/Tips payable \(\$3\.00\)/)).toBeInTheDocument();
    expect(screen.getByDisplayValue('1000 Cash')).toBeInTheDocument();
  });

  it('says so when there is nothing to show', async () => {
    accountingApi.mappings.mockResolvedValue([]);
    accountingApi.summary.mockResolvedValue({ days: [], unmapped: [] });
    renderPage();
    expect(await screen.findByText('No activity in this range')).toBeInTheDocument();
    expect(await screen.findByText('No mappings yet')).toBeInTheDocument();
  });

  it('reports a failed load', async () => {
    accountingApi.summary.mockRejectedValue(new Error('range too long'));
    renderPage();
    expect(await screen.findByText(/range too long/)).toBeInTheDocument();
  });

  it('adds, changes and removes a mapping', async () => {
    renderPage();
    await screen.findByDisplayValue('1000 Cash');
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: '4000 Sales' } });
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'revenue' } });
    fireEvent.change(screen.getByLabelText('Category, rate or tender'), { target: { value: 'Books' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add mapping' }));
    await waitFor(() => expect(accountingApi.saveMapping).toHaveBeenCalledWith({ sourceKind: 'revenue', sourceId: 'Books', accountRef: '4000 Sales' }));

    fireEvent.change(screen.getByLabelText('Account for Tender (all others)'), { target: { value: '1010 Bank' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(accountingApi.saveMapping).toHaveBeenCalledWith({ sourceKind: 'tender', sourceId: null, accountRef: '1010 Bank' }));

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(accountingApi.deleteMapping).toHaveBeenCalledWith('m1'));
  });

  it('shows a save failure', async () => {
    accountingApi.saveMapping.mockRejectedValue(new Error('nope'));
    renderPage();
    await screen.findByDisplayValue('1000 Cash');
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add mapping' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('nope');
  });

  it('downloads the CSV for the range', async () => {
    accountingApi.journalCsv.mockResolvedValue(new Blob(['x']));
    const create = vi.fn(() => 'blob:x');
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    renderPage();
    await screen.findByText('2026-01-15');
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-01-31' } });
    fireEvent.click(screen.getByRole('button', { name: /Download/ }));
    await waitFor(() => expect(revoke).toHaveBeenCalled());
    expect(accountingApi.journalCsv).toHaveBeenCalledWith({ from: '2026-01-01', to: '2026-01-31' });
  });

  it('asks for the campaign column only when the box is ticked', async () => {
    accountingApi.journalCsv.mockResolvedValue(new Blob(['x']));
    accountingApi.journalFile.mockResolvedValue(new Blob(['x']));
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: revoke });
    renderPage();
    await screen.findByText('2026-01-15');
    fireEvent.click(screen.getByLabelText(/Split by campaign/));

    fireEvent.click(screen.getByRole('button', { name: /Download/ }));
    await waitFor(() => expect(accountingApi.journalCsv).toHaveBeenCalledWith(expect.objectContaining({ from: expect.any(String) }), true));

    fireEvent.change(screen.getByLabelText('Format'), { target: { value: 'xero' } });
    fireEvent.click(screen.getByRole('button', { name: /Download/ }));
    await waitFor(() => expect(accountingApi.journalFile).toHaveBeenCalledWith('xero', expect.objectContaining({ to: expect.any(String) }), true));
  });

  it('downloads the format picked, such as the QuickBooks Desktop IIF file', async () => {
    accountingApi.journalFile.mockResolvedValue(new Blob(['x']));
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: revoke });
    renderPage();
    await screen.findByText('2026-01-15');
    fireEvent.change(screen.getByLabelText('Format'), { target: { value: 'iif' } });
    fireEvent.click(screen.getByRole('button', { name: /Download/ }));
    await waitFor(() => expect(revoke).toHaveBeenCalled());
    expect(accountingApi.journalFile).toHaveBeenCalledWith('iif', expect.objectContaining({ from: expect.any(String), to: expect.any(String) }));
  });

  it('shows a download failure', async () => {
    accountingApi.journalCsv.mockRejectedValue(new Error('over 366 days'));
    renderPage();
    await screen.findByText('2026-01-15');
    fireEvent.click(screen.getByRole('button', { name: /Download/ }));
    expect(await screen.findByText('over 366 days')).toBeInTheDocument();
  });
});
