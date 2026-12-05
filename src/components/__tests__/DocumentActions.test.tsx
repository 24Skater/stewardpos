import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

/** Download PDF and Send for quotes and invoices: the right endpoint, and what is said about the email. */

const quotesApi = { send: vi.fn(), downloadPdf: vi.fn() };
const invoicesApi = { send: vi.fn(), downloadPdf: vi.fn() };
vi.mock('@/lib/api', () => ({ quotesApi, invoicesApi }));

const { default: DocumentActions, emailStatusMessage } = await import('../DocumentActions');

beforeEach(() => {
  [quotesApi, invoicesApi].forEach((api) => Object.values(api).forEach((fn) => fn.mockReset()));
  vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() });
});

describe('DocumentActions', () => {
  it('sends a quote, reports it as emailed and notifies the parent', async () => {
    quotesApi.send.mockResolvedValue({ id: 'q1', emailStatus: 'sent' });
    const onSent = vi.fn();
    render(<DocumentActions kind="quote" id="q1" onSent={onSent} />);

    fireEvent.click(screen.getByRole('button', { name: /Send/ }));

    expect(await screen.findByRole('status')).toHaveTextContent('The quote was emailed.');
    expect(quotesApi.send).toHaveBeenCalledWith('q1');
    expect(onSent).toHaveBeenCalled();
  });

  it('says the invoice status is unchanged when email is not configured', async () => {
    invoicesApi.send.mockResolvedValue({ id: 'i1', emailStatus: 'logged' });
    render(<DocumentActions kind="invoice" id="i1" />);

    fireEvent.click(screen.getByRole('button', { name: /Send/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Email is not configured (written to the server log only); the invoice status is unchanged.'
    );
    expect(invoicesApi.send).toHaveBeenCalledWith('i1');
  });

  it('downloads the quote pdf through a temporary link', async () => {
    quotesApi.downloadPdf.mockResolvedValue(new Blob(['%PDF']));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<DocumentActions kind="quote" id="q1" />);

    fireEvent.click(screen.getByRole('button', { name: /Download PDF/ }));

    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(quotesApi.downloadPdf).toHaveBeenCalledWith('q1');
    click.mockRestore();
  });

  it('shows a failed download and a failed send', async () => {
    invoicesApi.downloadPdf.mockRejectedValue(new Error('No PDF yet'));
    invoicesApi.send.mockRejectedValue(new Error('Mail is down'));
    render(<DocumentActions kind="invoice" id="i1" />);

    fireEvent.click(screen.getByRole('button', { name: /Download PDF/ }));
    expect(await screen.findByText('No PDF yet')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Send/ }));
    expect(await screen.findByText('Mail is down')).toBeInTheDocument();
  });

  it('hides Send when the document cannot be sent', () => {
    render(<DocumentActions kind="invoice" id="i1" canSend={false} />);

    expect(screen.queryByRole('button', { name: /Send/ })).not.toBeInTheDocument();
  });

  it('words a switched-off template and a failed send', () => {
    expect(emailStatusMessage('invoice', 'suppressed')).toBe('The invoice email template is switched off; nothing was sent.');
    expect(emailStatusMessage('quote', 'failed')).toBe('The email could not be sent; the quote status is unchanged.');
  });

  it('words an unknown email status plainly', () => {
    expect(emailStatusMessage('quote', 'smtp_error')).toBe('Email was not sent (smtp error); the quote status is unchanged.');
  });
});
