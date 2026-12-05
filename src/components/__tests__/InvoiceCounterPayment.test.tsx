import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/** The register takes an invoice payment, found by number. */

const invoicesApi = { list: vi.fn(), recordPayment: vi.fn() };
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, invoicesApi };
});

const { default: InvoiceCounterPayment } = await import('../InvoiceCounterPayment');

const INVOICE = {
  id: 'i7',
  number: 7,
  displayNumber: 'INV-000007',
  customerName: 'Grace Church',
  status: 'sent',
  total: 108,
  paid: 0,
  balanceDue: 108,
};

function renderCounter() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InvoiceCounterPayment />
    </QueryClientProvider>
  );
}

function find(text: string) {
  fireEvent.change(screen.getByLabelText('Invoice number'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Find invoice' }));
}

beforeEach(() => {
  Object.values(invoicesApi).forEach((fn) => fn.mockReset());
});

describe('InvoiceCounterPayment', () => {
  it('finds an invoice by INV number and takes a cash payment', async () => {
    invoicesApi.list.mockResolvedValue({ invoices: [INVOICE], total: 1, hasMore: false });
    invoicesApi.recordPayment.mockResolvedValue({ invoice: { ...INVOICE, paid: 108, balanceDue: 0, status: 'paid' }, payment: {} });
    renderCounter();

    find('INV-000007');

    expect(await screen.findByText(/balance due \$108\.00/)).toBeInTheDocument();
    expect(invoicesApi.list).toHaveBeenCalledWith({ number: 7, limit: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));

    await waitFor(() => expect(invoicesApi.recordPayment).toHaveBeenCalledWith('i7', { method: 'cash', amountCents: 10800 }));
    expect(await screen.findByRole('status')).toHaveTextContent('Payment recorded on INV-000007. Balance due $0.00.');
    expect(screen.queryByRole('button', { name: 'Record payment' })).not.toBeInTheDocument();
  });

  it('accepts the bare integer', async () => {
    invoicesApi.list.mockResolvedValue({ invoices: [INVOICE], total: 1, hasMore: false });
    renderCounter();

    find('7');

    await waitFor(() => expect(invoicesApi.list).toHaveBeenCalledWith({ number: 7, limit: 1 }));
  });

  it('says when nothing matches, and when the number is not a number', async () => {
    invoicesApi.list.mockResolvedValue({ invoices: [], total: 0, hasMore: false });
    renderCounter();

    find('99');
    expect(await screen.findByRole('alert')).toHaveTextContent('No invoice 99 found');

    find('abc');
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter an invoice number');
  });

  it('shows a lookup failure', async () => {
    invoicesApi.list.mockRejectedValue(new Error('Forbidden'));
    renderCounter();

    find('5');

    expect(await screen.findByRole('alert')).toHaveTextContent('Forbidden');
  });

  it('offers no payment on a paid or void invoice', async () => {
    invoicesApi.list.mockResolvedValue({ invoices: [{ ...INVOICE, status: 'void' }], total: 1, hasMore: false });
    renderCounter();

    find('7');

    expect(await screen.findByText('This invoice takes no payment.')).toBeInTheDocument();
  });
});
