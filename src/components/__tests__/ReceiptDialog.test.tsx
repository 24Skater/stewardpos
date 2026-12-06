import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

/**
 * The post-sale receipt: the figures the cashier reads back to the customer,
 * the store details printed on it, and the email/SMS/print hand-off.
 *
 * Printing itself lives in `print-receipt.ts` and has its own tests; here only
 * the dialog's side of it is checked.
 */

const getSettings = vi.fn();
const resend = vi.fn();
const textReceipt = vi.fn();
vi.mock('@/lib/api', () => ({
  adminApi: { settings: { get: () => getSettings() } },
  receiptsApi: {
    resend: (id: string, email: string) => resend(id, email),
    text: (id: string, phone: string) => textReceipt(id, phone),
  },
}));

const printReceipt = vi.fn();
vi.mock('@/lib/print-receipt', () => ({
  printReceipt: (el: HTMLElement, title: string) => printReceipt(el, title),
}));

const toastSpy = vi.fn();
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: toastSpy, dismiss: vi.fn(), toasts: [] }),
}));

const ReceiptDialog = (await import('../ReceiptDialog')).default;

const ITEMS = [
  { id: 'p1', name: 'Blue Shirt', price: 20, quantity: 2, size: 'M', color: 'Blue' },
  { id: 'p2', name: 'Sticker', price: 1.5, quantity: 1 },
];

type Props = Partial<Parameters<typeof ReceiptDialog>[0]>;

function renderReceipt(props: Props = {}) {
  const onClose = vi.fn();
  render(
    <ReceiptDialog
      open
      onClose={onClose}
      orderId="abcdef1234567890"
      total={45.65}
      subtotal={41.5}
      tax={4.15}
      items={ITEMS}
      {...props}
    />
  );
  return { onClose, dialog: screen.getByRole('dialog') };
}

beforeEach(() => {
  vi.clearAllMocks();
  resend.mockReset();
  textReceipt.mockReset();
  getSettings.mockResolvedValue({});
});

describe('ReceiptDialog figures', () => {
  it('lists each line at its extended price with its options', () => {
    const { dialog } = renderReceipt();

    expect(within(dialog).getByText('Blue Shirt x2').parentElement).toHaveTextContent('$40.00');
    expect(within(dialog).getByText('M / Blue')).toBeInTheDocument();
    expect(within(dialog).getByText('Sticker').parentElement).toHaveTextContent('$1.50');
  });

  it('shows a separate Tip line only when there is a tip', () => {
    const { dialog } = renderReceipt({ tip: 3 });
    expect(within(dialog).getByText('Tip').parentElement).toHaveTextContent('$3.00');
  });

  it('omits the Tip line without a tip', () => {
    const { dialog } = renderReceipt();
    expect(within(dialog).queryByText('Tip')).not.toBeInTheDocument();
  });

  it('shows subtotal, tax and total, and a discount only when there is one', () => {
    const { dialog } = renderReceipt({ discount: 0 });

    expect(within(dialog).getByText('Subtotal').parentElement).toHaveTextContent('$41.50');
    expect(within(dialog).getByText('Tax').parentElement).toHaveTextContent('$4.15');
    expect(within(dialog).getByText('TOTAL').parentElement).toHaveTextContent('$45.65');
    expect(within(dialog).queryByText('Discount')).not.toBeInTheDocument();
  });

  it('prints the discount taken', () => {
    const { dialog } = renderReceipt({ discount: 3 });

    expect(within(dialog).getByText('Discount').parentElement).toHaveTextContent('-$3.00');
  });

  it('identifies the order by the short code a return asks for, with payment and auth', () => {
    const { dialog } = renderReceipt({ paymentMethod: 'Card', authCode: 'AUTH42' });

    expect(within(dialog).getByText('Order #ABCDEF12')).toBeInTheDocument();
    expect(within(dialog).getByText('*ABCDEF12*')).toBeInTheDocument();
    expect(within(dialog).getByText('Payment: CARD')).toBeInTheDocument();
    expect(within(dialog).getByText('Auth: AUTH42')).toBeInTheDocument();
  });

  it('prints the reference recorded against a custom payment type', () => {
    const { dialog } = renderReceipt({ paymentMethod: 'Check', paymentReferences: [{ name: 'Check', reference: '1042' }] });

    expect(within(dialog).getByText('Payment: CHECK')).toBeInTheDocument();
    expect(within(dialog).getByText('Check: 1042')).toBeInTheDocument();
  });

  it('falls back to safe defaults with no items or optional figures', () => {
    render(<ReceiptDialog open onClose={vi.fn()} orderId="o1" total={0} />);

    expect(screen.getByText('No items')).toBeInTheDocument();
    expect(screen.getByText('Payment: CASH')).toBeInTheDocument();
    expect(screen.queryByText(/^Auth:/)).not.toBeInTheDocument();
  });
});

describe('ReceiptDialog store details', () => {
  it('prints the store branding and address from settings', async () => {
    getSettings.mockResolvedValue({
      storeName: 'Corner Store',
      storeNumber: '7',
      storeAddress: '1 Main St',
      storeCity: 'Springfield',
      storeState: 'IL',
      storeZip: '62701',
      storePhone: '555-0100',
      receiptLogoUrl: 'https://example.com/logo.png',
      receiptHeaderText: 'Thanks for shopping local',
      receiptFooterText: 'No refunds after 30 days',
    });

    const { dialog } = renderReceipt();

    expect(await within(dialog).findByText('Corner Store')).toBeInTheDocument();
    expect(within(dialog).getByText('Store #7')).toBeInTheDocument();
    expect(within(dialog).getByText('1 Main St')).toBeInTheDocument();
    expect(within(dialog).getByText('Springfield, IL, 62701')).toBeInTheDocument();
    expect(within(dialog).getByText('Tel: 555-0100')).toBeInTheDocument();
    expect(within(dialog).getByText('Thanks for shopping local')).toBeInTheDocument();
    expect(within(dialog).getByText('No refunds after 30 days')).toBeInTheDocument();
    expect(within(dialog).getByAltText('Store Logo')).toHaveAttribute('src', 'https://example.com/logo.png');
  });

  it('hides the logo and barcode when the store turns them off', async () => {
    getSettings.mockResolvedValue({
      storeName: 'Corner Store',
      receiptLogoUrl: 'https://example.com/logo.png',
      receiptShowLogo: false,
      receiptShowBarcode: false,
    });

    const { dialog } = renderReceipt();

    await within(dialog).findByText('Corner Store');
    expect(within(dialog).queryByAltText('Store Logo')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('*ABCDEF12*')).not.toBeInTheDocument();
  });

  it('joins a partial address without a dangling comma', async () => {
    getSettings.mockResolvedValue({ storeName: 'S', storeCity: 'Springfield', storeZip: '62701' });

    const { dialog } = renderReceipt();

    expect(await within(dialog).findByText('Springfield 62701')).toBeInTheDocument();
  });

  it('still shows the receipt when settings fail to load', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    getSettings.mockRejectedValue(new Error('offline'));

    const { dialog } = renderReceipt();

    await waitFor(() => expect(consoleError).toHaveBeenCalled());
    expect(within(dialog).getByText('Store Name')).toBeInTheDocument();
    consoleError.mockRestore();
  });

  it('does not fetch settings while closed', () => {
    render(<ReceiptDialog open={false} onClose={vi.fn()} orderId="o1" total={0} />);

    expect(getSettings).not.toHaveBeenCalled();
  });
});

describe('ReceiptDialog text receipt', () => {
  const smsOn = { providers: { sms: { provider: 'twilio' } } };
  const textButton = (dialog: HTMLElement) => within(dialog).findByRole('button', { name: /text receipt/i });


  it('is hidden when SMS is off or unset', async () => {
    getSettings.mockResolvedValue({ storeName: 'Shop', providers: { sms: { provider: 'off' } } });
    const { dialog } = renderReceipt();
    await within(dialog).findByText('Shop');
    expect(within(dialog).queryByRole('button', { name: /text receipt/i })).not.toBeInTheDocument();
  });

  it('shows once SMS is set up, prefilled with the customer phone', async () => {
    getSettings.mockResolvedValue(smsOn);
    const { dialog } = renderReceipt({ customerPhone: '5551234567' });
    expect(await textButton(dialog)).toBeEnabled();
    expect(within(dialog).getByLabelText('Text Receipt')).toHaveValue('(555) 123-4567');
  });

  it('needs a full number before it can be sent', async () => {
    getSettings.mockResolvedValue(smsOn);
    const { dialog } = renderReceipt();
    expect(await textButton(dialog)).toBeDisabled();
  });

  it('toasts "Text sent" on success', async () => {
    getSettings.mockResolvedValue(smsOn);
    textReceipt.mockResolvedValue({ status: 'sent', detail: 'ok' });
    const { dialog } = renderReceipt({ customerPhone: '5551234567' });
    fireEvent.click(await textButton(dialog));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'Text sent' })));
    expect(textReceipt).toHaveBeenCalledWith('abcdef1234567890', '5551234567');
  });

  it('shows the detail when suppressed or failed', async () => {
    getSettings.mockResolvedValue(smsOn);
    const { dialog } = renderReceipt({ customerPhone: '5551234567' });
    const button = await textButton(dialog);

    textReceipt.mockResolvedValueOnce({ status: 'suppressed', detail: 'This number opted out of texts' });
    fireEvent.click(button);
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ description: 'This number opted out of texts' }))
    );

    textReceipt.mockResolvedValueOnce({ status: 'failed', detail: 'Twilio: bad number (error 21211)' });
    fireEvent.click(button);
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ description: 'Twilio: bad number (error 21211)' }))
    );
  });

  it('shows the server refusal for a large donation', async () => {
    getSettings.mockResolvedValue(smsOn);
    textReceipt.mockImplementation(() => new Promise((_, reject) => setTimeout(() => reject(new Error('Send this receipt by email: donations of $250 or more need a full acknowledgment')), 0)));
    const { dialog } = renderReceipt({ customerPhone: '5551234567' });
    fireEvent.click(await textButton(dialog));
    await waitFor(() => expect(toastSpy).toHaveBeenCalled());
    expect(toastSpy.mock.calls[0][0].description).toContain('Send this receipt by email');
  });

  it('disables the button while sending', async () => {
    getSettings.mockResolvedValue(smsOn);
    textReceipt.mockReturnValue(new Promise(() => {}));
    const { dialog } = renderReceipt({ customerPhone: '5551234567' });
    const button = await textButton(dialog);
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
  });
});

describe('ReceiptDialog delivery', () => {
  const sendButtons = (dialog: HTMLElement) => within(dialog).getAllByRole('button', { name: /send/i });

  it('requires an email before sending', () => {
    const { dialog, onClose } = renderReceipt();

    fireEvent.click(sendButtons(dialog)[0]);

    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'Email required' }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('emails the receipt through the server, confirms it, and closes', async () => {
    resend.mockResolvedValue({ sentTo: 'pat@example.com', status: 'sent' });
    const { dialog, onClose } = renderReceipt();
    fireEvent.change(within(dialog).getByLabelText('Email Receipt'), { target: { value: 'pat@example.com' } });

    fireEvent.click(sendButtons(dialog)[0]);

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(resend).toHaveBeenCalledWith('abcdef1234567890', 'pat@example.com');
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Email sent!', description: 'Receipt sent to pat@example.com' })
    );
  });

  it('says nothing was sent when email is not set up', async () => {
    resend.mockResolvedValue({ sentTo: 'pat@example.com', status: 'logged' });
    const { dialog, onClose } = renderReceipt();
    fireEvent.change(within(dialog).getByLabelText('Email Receipt'), { target: { value: 'pat@example.com' } });

    fireEvent.click(sendButtons(dialog)[0]);

    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ description: 'Email is not set up, so nothing was sent' })
      )
    );
    expect(toastSpy).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'Email sent!' }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows the server error when sending fails', async () => {
    resend.mockRejectedValue(new Error('The receipt could not be sent: smtp down'));
    const { dialog, onClose } = renderReceipt();
    fireEvent.change(within(dialog).getByLabelText('Email Receipt'), { target: { value: 'pat@example.com' } });

    fireEvent.click(sendButtons(dialog)[0]);

    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ description: 'The receipt could not be sent: smtp down', variant: 'destructive' })
      )
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it('offers no SMS option', () => {
    const { dialog } = renderReceipt();

    expect(within(dialog).queryByLabelText('SMS Receipt')).not.toBeInTheDocument();
    expect(sendButtons(dialog)).toHaveLength(1);
  });

  it('prints the receipt itself, titled with the order', () => {
    printReceipt.mockReturnValue(true);
    const { dialog } = renderReceipt();

    fireEvent.click(within(dialog).getByRole('button', { name: /print/i }));

    const [el, title] = printReceipt.mock.calls[0];
    expect(title).toBe('Receipt - abcdef1234567890');
    expect(el).toHaveTextContent('Blue Shirt x2');
    expect(el).not.toHaveTextContent('Email Receipt');
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it('says so when the print window is blocked', () => {
    printReceipt.mockReturnValue(false);
    const { dialog } = renderReceipt();

    fireEvent.click(within(dialog).getByRole('button', { name: /print/i }));

    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Unable to open print window', variant: 'destructive' })
    );
  });

  it('closes from the Close button', () => {
    const { dialog, onClose } = renderReceipt();

    fireEvent.click(within(dialog).getAllByRole('button', { name: /^close$/i })[0]);

    expect(onClose).toHaveBeenCalled();
  });
});
