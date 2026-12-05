import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

/** Admin invoices: list by status with paging, detail, record payment, over-payment, void, PDF and send. */

const invoicesApi = {
  list: vi.fn(),
  get: vi.fn(),
  recordPayment: vi.fn(),
  void: vi.fn(),
  send: vi.fn(),
  downloadPdf: vi.fn(),
};
const adminApi = { settings: { get: vi.fn() } };
vi.mock('@/lib/api', () => ({ invoicesApi, quotesApi: {}, adminApi }));
vi.mock('@/components/AdminLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const { default: AdminInvoices } = await import('../admin/AdminInvoices');

const base = {
  number: 5,
  displayNumber: 'INV-000005',
  customerName: 'Grace Church',
  status: 'sent',
  issueDate: '2026-03-01',
  dueDate: '2026-03-31',
  subtotal: 100,
  taxTotal: 8,
  total: 108,
  paid: 0,
  balanceDue: 108,
  createdAt: 1,
};
const SENT = { ...base, id: 'i5' };
const detail = (over: object = {}) => ({
  ...SENT,
  lines: [{ id: 'l1', description: 'Studio hour', quantity: 2, unitPrice: 50, lineTotal: 100 }],
  payments: [],
  ...over,
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AdminInvoices />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

async function openInvoice() {
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Open INV-000005' }));
  return screen.findByRole('dialog');
}

beforeEach(() => {
  Object.values(invoicesApi).forEach((fn) => fn.mockReset());
  invoicesApi.list.mockResolvedValue({ invoices: [SENT], total: 60, hasMore: true });
  invoicesApi.get.mockResolvedValue(detail());
  adminApi.settings.get.mockReset();
  adminApi.settings.get.mockResolvedValue({ tenderTypes: [] });
});

describe('AdminInvoices', () => {
  it('lists invoices and pages through them', async () => {
    renderPage();

    expect(await screen.findByText('INV-000005')).toBeInTheDocument();
    expect(screen.getByText('Showing 1-25 of 60')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    await waitFor(() => expect(invoicesApi.list).toHaveBeenLastCalledWith({ status: undefined, limit: 25, offset: 25 }));
  });

  it('filters by status and returns to the first page', async () => {
    renderPage();
    await screen.findByText('INV-000005');

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'overdue' } });

    await waitFor(() => expect(invoicesApi.list).toHaveBeenLastCalledWith({ status: 'overdue', limit: 25, offset: 0 }));
  });

  it('says so when there are no invoices', async () => {
    invoicesApi.list.mockResolvedValue({ invoices: [], total: 0, hasMore: false });
    renderPage();

    expect(await screen.findByText('No invoices found')).toBeInTheDocument();
  });

  it('shows lines, balance due and payments in the detail', async () => {
    invoicesApi.get.mockResolvedValue(
      detail({ paid: 8, balanceDue: 100, status: 'partly_paid', payments: [{ id: 'p1', method: 'zelle', amount: 8, reference: 'Z9', createdAt: 1 }] })
    );
    const dialog = await openInvoice();

    expect(await within(dialog).findByText('Studio hour')).toBeInTheDocument();
    expect(within(dialog).getByText('Balance due').nextSibling).toHaveTextContent('$100.00');
    expect(within(dialog).getByText(/Zelle \(Z9\)/)).toBeInTheDocument();
  });

  it('records a payment in cents and shows the new balance', async () => {
    invoicesApi.recordPayment.mockResolvedValue({ invoice: { ...SENT, paid: 50, balanceDue: 58, status: 'partly_paid' }, payment: {} });
    const dialog = await openInvoice();
    await within(dialog).findByText('Studio hour');
    invoicesApi.get.mockResolvedValue(detail({ paid: 50, balanceDue: 58, status: 'partly_paid', payments: [{ id: 'p1', method: 'cash', amount: 50, createdAt: 1 }] }));

    fireEvent.change(within(dialog).getByLabelText('Amount'), { target: { value: '50.00' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));

    await waitFor(() => expect(invoicesApi.recordPayment).toHaveBeenCalledWith('i5', { method: 'cash', amountCents: 5000 }));
    await waitFor(() => expect(within(dialog).getByText('Balance due').nextSibling).toHaveTextContent('$58.00'));
    expect(within(dialog).getByText('partly paid')).toBeInTheDocument();
  });

  describe('the shops own payment types', () => {
    const ZELLE = { id: 't-zelle', name: 'Zelle', enabled: true, sortOrder: 0, referenceMode: 'optional', referenceLabel: 'Confirmation #', cashierNote: 'Send to 555-0100' };
    const CHECK = { id: 't-check', name: 'Check', enabled: true, sortOrder: 1, referenceMode: 'required', referenceLabel: 'Check #', cashierNote: null };
    const openWithTypes = async () => {
      adminApi.settings.get.mockResolvedValue({ tenderTypes: [ZELLE, CHECK] });
      invoicesApi.recordPayment.mockResolvedValue({ invoice: { ...SENT, paid: 108, balanceDue: 0, status: 'paid' }, payment: {} });
      const dialog = await openInvoice();
      await within(dialog).findByText('Studio hour');
      await within(dialog).findByTestId('pay-custom-t-zelle');
      return dialog;
    };

    it('offers the types as buttons, with no separate Zelle method, and sends the chosen one with its reference', async () => {
      const dialog = await openWithTypes();
      expect(within(dialog).queryByTestId('pay-method-zelle')).not.toBeInTheDocument();
      expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument();
      expect(within(dialog).getByText('Send to 555-0100')).toBeInTheDocument();

      fireEvent.click(within(dialog).getByTestId('pay-custom-t-zelle'));
      fireEvent.change(within(dialog).getByLabelText('Confirmation # (optional)'), { target: { value: ' ZL-5 ' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));

      await waitFor(() => expect(invoicesApi.recordPayment).toHaveBeenCalledWith('i5', { method: 'custom', tenderTypeId: 't-zelle', reference: 'ZL-5', amountCents: 10800 }));
    });

    it('holds back a required reference, and choosing a method again drops the type', async () => {
      const dialog = await openWithTypes();
      fireEvent.click(within(dialog).getByTestId('pay-custom-t-check'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('Enter Check # for Check');
      expect(invoicesApi.recordPayment).not.toHaveBeenCalled();

      fireEvent.click(within(dialog).getByTestId('pay-method-card'));
      expect(within(dialog).queryByLabelText('Check #')).not.toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
      await waitFor(() => expect(invoicesApi.recordPayment).toHaveBeenCalledWith('i5', { method: 'card', amountCents: 10800 }));
    });

    it('is one choice at a time: a type after a built-in is sent as custom with its id, and never as cash with an id', async () => {
      const dialog = await openWithTypes();
      fireEvent.click(within(dialog).getByTestId('pay-custom-t-zelle'));
      fireEvent.click(within(dialog).getByTestId('pay-method-other'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
      await waitFor(() => expect(invoicesApi.recordPayment).toHaveBeenLastCalledWith('i5', { method: 'other', amountCents: 10800 }));
      fireEvent.click(within(dialog).getByTestId('pay-custom-t-zelle'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
      await waitFor(() => expect(invoicesApi.recordPayment).toHaveBeenLastCalledWith('i5', { method: 'custom', tenderTypeId: 't-zelle', amountCents: 10800 }));
    });

    it('lists a payment by its type name and reference, and a legacy zelle payment as Zelle', async () => {
      invoicesApi.get.mockResolvedValue(detail({ paid: 20, balanceDue: 88, payments: [
        { id: 'p1', method: 'custom', tenderName: 'Venmo', amount: 10, reference: '@shop', createdAt: 1 },
        { id: 'p2', method: 'custom', tenderName: null, amount: 5, createdAt: 1 },
        { id: 'p3', method: 'zelle', amount: 5, createdAt: 1 },
      ] }));
      const dialog = await openInvoice();
      expect(await within(dialog).findByText(/Venmo \(@shop\)/)).toBeInTheDocument();
      expect(within(dialog).getByText(/^Payment,/)).toBeInTheDocument();
      expect(within(dialog).getByText(/^Zelle,/)).toBeInTheDocument();
    });
  });

  it('shows the server error when a payment exceeds the balance', async () => {
    invoicesApi.recordPayment.mockRejectedValue(new Error('Payment exceeds the balance due'));
    const dialog = await openInvoice();
    await within(dialog).findByText('Studio hour');

    fireEvent.change(within(dialog).getByLabelText('Amount'), { target: { value: '500' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Payment exceeds the balance due');
  });

  it('rejects a zero amount before calling the server', async () => {
    const dialog = await openInvoice();
    await within(dialog).findByText('Studio hour');

    fireEvent.change(within(dialog).getByLabelText('Amount'), { target: { value: '0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('greater than zero');
    expect(invoicesApi.recordPayment).not.toHaveBeenCalled();
  });

  it('disables void when the invoice has payments', async () => {
    invoicesApi.get.mockResolvedValue(detail({ payments: [{ id: 'p1', method: 'cash', amount: 5, createdAt: 1 }], paid: 5 }));
    const dialog = await openInvoice();

    expect(await within(dialog).findByRole('button', { name: 'Void invoice' })).toBeDisabled();
  });

  it('voids an invoice with no payments', async () => {
    invoicesApi.void.mockResolvedValue({ ...SENT, status: 'void' });
    const dialog = await openInvoice();

    fireEvent.click(await within(dialog).findByRole('button', { name: 'Void invoice' }));

    await waitFor(() => expect(invoicesApi.void).toHaveBeenCalledWith('i5'));
  });

  it('shows a void failure', async () => {
    invoicesApi.void.mockRejectedValue(new Error('Cannot void'));
    const dialog = await openInvoice();

    fireEvent.click(await within(dialog).findByRole('button', { name: 'Void invoice' }));

    expect(await within(dialog).findByText('Cannot void')).toBeInTheDocument();
  });

  it('offers no payment form or void on a void invoice', async () => {
    invoicesApi.get.mockResolvedValue(detail({ status: 'void' }));
    const dialog = await openInvoice();
    await within(dialog).findByText('Studio hour');

    expect(within(dialog).queryByRole('button', { name: 'Record payment' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Void invoice' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
  });

  it('downloads the pdf and shows the email status after Send', async () => {
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    invoicesApi.downloadPdf.mockResolvedValue(new Blob(['%PDF']));
    invoicesApi.send.mockResolvedValue({ ...detail(), emailStatus: 'logged' });
    const dialog = await openInvoice();

    fireEvent.click(await within(dialog).findByRole('button', { name: /Download PDF/ }));
    await waitFor(() => expect(invoicesApi.downloadPdf).toHaveBeenCalledWith('i5'));

    fireEvent.click(within(dialog).getByRole('button', { name: /Send/ }));
    await waitFor(() => expect(invoicesApi.send).toHaveBeenCalledWith('i5'));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Email is not configured (written to the server log only); the invoice status is unchanged.');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});
