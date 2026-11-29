import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

/** Quote to invoice (with a deposit request) and quote to register order. */

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});

const invoicesApi = { fromQuote: vi.fn(), send: vi.fn(), downloadPdf: vi.fn() };
vi.mock('@/lib/api', () => ({ invoicesApi, quotesApi: { send: vi.fn(), downloadPdf: vi.fn() } }));

const { default: QuoteFlowActions } = await import('../QuoteFlowActions');

type TestQuote = { id: string; status: string; items: Array<{ productId?: string; serviceId?: string }> };

const productQuote: TestQuote = { id: 'q1', status: 'accepted', items: [{ productId: 'p1' }] };

function renderActions(quote = productQuote, onChanged = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <QuoteFlowActions quote={quote} onChanged={onChanged} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return onChanged;
}

beforeEach(() => {
  navigate.mockReset();
  Object.values(invoicesApi).forEach((fn) => fn.mockReset());
});

describe('QuoteFlowActions', () => {
  it('converts a quote to an invoice and shows the deposit due', async () => {
    invoicesApi.fromQuote.mockResolvedValue({ invoice: { displayNumber: 'INV-000012' }, depositDue: 25 });
    const onChanged = renderActions({ id: 'q1', status: 'sent', items: [{ serviceId: 's1' }] });

    fireEvent.change(screen.getByLabelText('Deposit to request (optional)'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Convert to invoice' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Invoice INV-000012 created. Deposit due: $25.00.');
    expect(invoicesApi.fromQuote).toHaveBeenCalledWith({ quoteId: 'q1', depositCents: 2500 });
    expect(onChanged).toHaveBeenCalled();
  });

  it('converts without a deposit', async () => {
    invoicesApi.fromQuote.mockResolvedValue({ invoice: { displayNumber: 'INV-000013' }, depositDue: 0 });
    renderActions();

    fireEvent.click(screen.getByRole('button', { name: 'Convert to invoice' }));

    await waitFor(() => expect(invoicesApi.fromQuote).toHaveBeenCalledWith({ quoteId: 'q1' }));
    expect(await screen.findByRole('status')).not.toHaveTextContent('Deposit due');
  });

  it('shows the server message when the conversion is refused', async () => {
    invoicesApi.fromQuote.mockRejectedValue(new Error('Quote already converted'));
    renderActions();

    fireEvent.click(screen.getByRole('button', { name: 'Convert to invoice' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Quote already converted');
  });

  it('rejects an invalid deposit before calling the server', () => {
    renderActions();

    fireEvent.change(screen.getByLabelText('Deposit to request (optional)'), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Convert to invoice' }));

    expect(screen.getByRole('alert')).toHaveTextContent('greater than zero');
    expect(invoicesApi.fromQuote).not.toHaveBeenCalled();
  });

  it('opens the register with the quote id for pay now, carrying no prices', () => {
    renderActions();

    fireEvent.click(screen.getByRole('button', { name: 'Pay now at the register' }));

    expect(navigate).toHaveBeenCalledWith('/pos', { state: { quoteId: 'q1' } });
  });

  it('offers no register payment for a quote with service lines or one not yet accepted', () => {
    renderActions({ id: 'q2', status: 'accepted', items: [{ productId: 'p1' }, { serviceId: 's1' }] });

    expect(screen.queryByRole('button', { name: 'Pay now at the register' })).not.toBeInTheDocument();
    expect(screen.getByText(/billed by invoice/)).toBeInTheDocument();
  });

  it('offers no conversion once the quote is completed', () => {
    renderActions({ id: 'q3', status: 'completed', items: [] });

    expect(screen.queryByRole('button', { name: 'Convert to invoice' })).not.toBeInTheDocument();
  });
});
