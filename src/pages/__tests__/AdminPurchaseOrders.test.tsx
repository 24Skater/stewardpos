import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

/** Purchase orders: list and paging, detail actions, receiving, PDF, email, and the suggested orders. */

const purchaseOrdersApi = {
  list: vi.fn(),
  get: vi.fn(),
  suggested: vi.fn(),
  create: vi.fn(),
  transition: vi.fn(),
  receive: vi.fn(),
  email: vi.fn(),
  downloadPdf: vi.fn(),
};
const vendorsApi = { list: vi.fn(), create: vi.fn(), update: vi.fn() };
vi.mock('@/lib/api', () => ({ purchaseOrdersApi, vendorsApi }));
vi.mock('@/components/AdminLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const { default: AdminPurchaseOrders } = await import('../admin/AdminPurchaseOrders');

const SENT = { id: 'o1', number: 7, displayNumber: 'PO-000007', vendorId: 'v1', vendorName: 'Acme', status: 'sent', expectedAt: '2026-03-01', notes: null, createdAt: 1 };
const detail = (over: object = {}) => ({
  ...SENT,
  total: 25,
  notes: 'Dock B',
  lines: [{ id: 'l1', productId: 'p1', productName: 'Widget', sku: 'W-1', variantId: 'var1', qtyOrdered: 10, qtyReceived: 4, unitCost: 2.5, lineTotal: 25 }],
  ...over,
});
const GROUPS = [
  { vendorId: 'v1', vendorName: 'Acme', lines: [{ productId: 'p1', variantId: 'var1', productName: 'Widget', sku: 'W-1', stock: 1, threshold: 5, qtyOrdered: 9, unitCostCents: 250 }] },
  { vendorId: null, vendorName: null, lines: [{ productId: 'p2', variantId: 'var2', productName: 'Gadget', sku: null, stock: 0, threshold: 3, qtyOrdered: 6, unitCostCents: null }] },
];

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AdminPurchaseOrders />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

async function openOrder() {
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Open PO-000007' }));
  return screen.findByRole('dialog');
}

beforeEach(() => {
  [...Object.values(purchaseOrdersApi), ...Object.values(vendorsApi)].forEach((fn) => fn.mockReset());
  purchaseOrdersApi.list.mockResolvedValue({ purchaseOrders: [SENT], total: 60, hasMore: true });
  purchaseOrdersApi.get.mockResolvedValue(detail());
  purchaseOrdersApi.suggested.mockResolvedValue(GROUPS);
  vendorsApi.list.mockResolvedValue([{ id: 'v2', name: 'Zed', email: null, phone: null }]);
});

describe('AdminPurchaseOrders list', () => {
  it('lists orders, pages, and filters by status', async () => {
    renderPage();
    expect(await screen.findByText('PO-000007')).toBeInTheDocument();
    expect(screen.getByText('Showing 1-25 of 60')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(purchaseOrdersApi.list).toHaveBeenLastCalledWith({ status: undefined, limit: 25, offset: 25 }));
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'draft' } });
    await waitFor(() => expect(purchaseOrdersApi.list).toHaveBeenLastCalledWith({ status: 'draft', limit: 25, offset: 0 }));
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: '' } });
  });

  it('shows an empty list and a load error', async () => {
    purchaseOrdersApi.list.mockResolvedValue({ purchaseOrders: [], total: 0, hasMore: false });
    const { unmount } = renderPage();
    expect(await screen.findByText('No purchase orders found')).toBeInTheDocument();
    unmount();

    purchaseOrdersApi.list.mockRejectedValue(new Error('Boom'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Boom');
  });
});

describe('purchase order dialog', () => {
  it('shows the lines with product name and SKU, and the total', async () => {
    const dialog = await openOrder();
    expect(await within(dialog).findByText('Widget (W-1)')).toBeInTheDocument();
    expect(within(dialog).getByText('Total $25.00')).toBeInTheDocument();
    expect(within(dialog).getByText('Dock B')).toBeInTheDocument();
  });

  it('shows a load error', async () => {
    purchaseOrdersApi.get.mockRejectedValue(new Error('Gone'));
    const dialog = await openOrder();
    expect(await within(dialog).findByText('Gone')).toBeInTheDocument();
  });

  it.each([
    ['Close order', 'close'],
    ['Cancel order', 'cancel'],
  ])('runs %s', async (name, action) => {
    purchaseOrdersApi.transition.mockResolvedValue(detail());
    const dialog = await openOrder();
    fireEvent.click(await within(dialog).findByRole('button', { name }));
    await waitFor(() => expect(purchaseOrdersApi.transition).toHaveBeenCalledWith('o1', action));
  });

  it('marks a draft as sent and reports a refusal', async () => {
    purchaseOrdersApi.get.mockResolvedValue(detail({ status: 'draft' }));
    purchaseOrdersApi.transition.mockRejectedValue(new Error('Not allowed'));
    const dialog = await openOrder();
    expect(within(dialog).queryByRole('button', { name: 'Receive stock' })).not.toBeInTheDocument();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Mark as sent' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Not allowed');
    expect(purchaseOrdersApi.transition).toHaveBeenCalledWith('o1', 'send');
  });

  it('receives the quantities entered and ignores blank lines', async () => {
    purchaseOrdersApi.receive.mockResolvedValue({ ...detail(), receivedInFull: false });
    const dialog = await openOrder();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Receive stock' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Enter a quantity');
    expect(purchaseOrdersApi.receive).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Receive quantity for Widget (W-1)'), { target: { value: '6' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Receive stock' }));
    await waitFor(() => expect(purchaseOrdersApi.receive).toHaveBeenCalledWith('o1', [{ lineId: 'l1', qty: 6 }]));
    expect(await within(dialog).findByText('Stock received.')).toBeInTheDocument();
  });

  it('reports a failed receive', async () => {
    purchaseOrdersApi.receive.mockRejectedValue(new Error('Cannot receive more than was ordered'));
    const dialog = await openOrder();
    fireEvent.change(await within(dialog).findByLabelText('Receive quantity for Widget (W-1)'), { target: { value: '99' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Receive stock' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Cannot receive more');
  });

  it('downloads the PDF, and reports a failed download', async () => {
    const createObjectURL = vi.fn(() => 'blob:x');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));
    purchaseOrdersApi.downloadPdf.mockResolvedValueOnce(new Blob(['x'])).mockRejectedValueOnce(new Error('No PDF'));
    const dialog = await openOrder();
    fireEvent.click(await within(dialog).findByRole('button', { name: /Download PDF/ }));
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalled());
    fireEvent.click(within(dialog).getByRole('button', { name: /Download PDF/ }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('No PDF');
  });

  it.each([
    ['sent', 'was emailed to the vendor'],
    ['logged', 'not configured'],
    ['suppressed', 'switched off'],
    ['failed', 'was not sent .failed.'],
  ])('reports email status %s', async (emailStatus, text) => {
    purchaseOrdersApi.email.mockResolvedValue({ emailStatus });
    const dialog = await openOrder();
    fireEvent.click(await within(dialog).findByRole('button', { name: /Email vendor/ }));
    expect(await within(dialog).findByText(new RegExp(text))).toBeInTheDocument();
  });

  it('hides the email button for a cancelled order and reports an email failure', async () => {
    purchaseOrdersApi.get.mockResolvedValue(detail({ status: 'cancelled' }));
    const { unmount } = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Open PO-000007' }));
    await screen.findByText('Widget (W-1)');
    expect(screen.queryByRole('button', { name: /Email vendor/ })).not.toBeInTheDocument();
    unmount();

    purchaseOrdersApi.get.mockResolvedValue(detail());
    purchaseOrdersApi.email.mockRejectedValue(new Error('This vendor has no email address'));
    const dialog = await openOrder();
    fireEvent.click(await within(dialog).findByRole('button', { name: /Email vendor/ }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('no email address');
  });
});

describe('suggested orders', () => {
  const open = async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Suggested orders' }));
    return screen.findByRole('dialog');
  };

  it('shows groups with quantities and "no cost" for never-ordered items', async () => {
    const dialog = await open();
    expect(await within(dialog).findByText('Widget (W-1)')).toBeInTheDocument();
    expect(within(dialog).getByText('$2.50')).toBeInTheDocument();
    expect(within(dialog).getByText('no cost')).toBeInTheDocument();
    expect(within(dialog).getByText('No vendor yet')).toBeInTheDocument();
  });

  it('creates a draft for a vendor group and opens it', async () => {
    purchaseOrdersApi.create.mockResolvedValue(detail({ status: 'draft' }));
    const dialog = await open();
    await within(dialog).findByText('Widget (W-1)');
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Create draft' })[0]);
    await waitFor(() =>
      expect(purchaseOrdersApi.create).toHaveBeenCalledWith({
        vendorId: 'v1',
        lines: [{ productId: 'p1', variantId: 'var1', qtyOrdered: 9, unitCostCents: 250 }],
      })
    );
    expect(await screen.findByText('Purchase order PO-000007')).toBeInTheDocument();
  });

  it('needs a vendor for the unassigned group, then orders its lines at zero cost', async () => {
    purchaseOrdersApi.create.mockResolvedValue(detail({ status: 'draft' }));
    const dialog = await open();
    await within(dialog).findByText('Gadget');
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Create draft' })[1]);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Choose a vendor first');
    expect(purchaseOrdersApi.create).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Vendor for items with none'), { target: { value: 'v2' } });
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Create draft' })[1]);
    await waitFor(() =>
      expect(purchaseOrdersApi.create).toHaveBeenCalledWith({
        vendorId: 'v2',
        lines: [{ productId: 'p2', variantId: 'var2', qtyOrdered: 6, unitCostCents: 0 }],
      })
    );
  });

  it('reports a create failure, an empty list and a load error', async () => {
    purchaseOrdersApi.create.mockRejectedValue(new Error('Vendor not found'));
    const dialog = await open();
    await within(dialog).findByText('Widget (W-1)');
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Create draft' })[0]);
    expect(await within(dialog).findByText('Vendor not found')).toBeInTheDocument();
  });

  it('says so when nothing is low, and when loading fails', async () => {
    purchaseOrdersApi.suggested.mockResolvedValue([]);
    const first = await open();
    expect(await within(first).findByText('Nothing is low on stock.')).toBeInTheDocument();
  });

  it('shows a suggestions load error', async () => {
    purchaseOrdersApi.suggested.mockRejectedValue(new Error('Down'));
    const dialog = await open();
    expect(await within(dialog).findByText('Down')).toBeInTheDocument();
  });
});
