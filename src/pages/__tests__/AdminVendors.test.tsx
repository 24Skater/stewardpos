import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

const vendorsApi = { list: vi.fn(), create: vi.fn(), update: vi.fn() };
vi.mock('@/lib/api', () => ({ vendorsApi, purchaseOrdersApi: {} }));
vi.mock('@/components/AdminLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const { default: AdminVendors } = await import('../admin/AdminVendors');

const ACME = { id: 'v1', name: 'Acme', email: 'a@acme.test', phone: null, externalSource: null, externalId: null };

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AdminVendors />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  Object.values(vendorsApi).forEach((fn) => fn.mockReset());
  vendorsApi.list.mockResolvedValue([ACME]);
});

describe('AdminVendors', () => {
  it('lists vendors', async () => {
    renderPage();
    expect(await screen.findByText('Acme')).toBeInTheDocument();
    expect(screen.getByText('a@acme.test')).toBeInTheDocument();
  });

  it('says so when there are none, and when loading fails', async () => {
    vendorsApi.list.mockResolvedValue([]);
    const { unmount } = renderPage();
    expect(await screen.findByText('No vendors yet')).toBeInTheDocument();
    unmount();
    vendorsApi.list.mockRejectedValue(new Error('Boom'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Boom');
  });

  it('creates a vendor, sending blank fields as null', async () => {
    vendorsApi.create.mockResolvedValue(ACME);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add vendor' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: ' Zed Supply ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save vendor' }));
    await waitFor(() => expect(vendorsApi.create).toHaveBeenCalledWith({ name: 'Zed Supply', email: null, phone: null }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('edits a vendor', async () => {
    vendorsApi.update.mockResolvedValue(ACME);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Acme' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Phone'), { target: { value: '555' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save vendor' }));
    await waitFor(() => expect(vendorsApi.update).toHaveBeenCalledWith('v1', { name: 'Acme', email: 'a@acme.test', phone: '555' }));
  });

  it('shows a save failure and keeps the dialog open', async () => {
    vendorsApi.create.mockRejectedValue(new Error('Duplicate vendor'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add vendor' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Acme' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save vendor' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Duplicate vendor');
  });
});
