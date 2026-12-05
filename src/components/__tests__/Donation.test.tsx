import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import DonationDialog from '../DonationDialog';
import DonationSettings, { parsePresets } from '../settings/DonationSettings';
import Cart from '../Cart';
import Receipt from '../Receipt';
import { roundUpCents } from '@/lib/donation';
import { displayCartOf } from '@/lib/displayCart';
import { offlineSaleRefusal } from '@/lib/offline/saleQueue';
import type { CreateOrderRequest, Order, OrderItem, Settings } from '@/lib/api';

const onSet = vi.fn();
const onRemove = vi.fn();
const onClose = vi.fn();

beforeEach(() => {
  onSet.mockReset();
  onRemove.mockReset();
  onClose.mockReset();
});

function dialog(over: Partial<Parameters<typeof DonationDialog>[0]> = {}) {
  render(
    <DonationDialog
      open label="Donation" presetsCents={[100, 500, 1000]} maxCents={100_000} saleCents={1234}
      currentCents={null} onSet={onSet} onRemove={onRemove} onClose={onClose} {...over}
    />
  );
}

describe('roundUpCents', () => {
  it('brings a total up to the next dollar, and offers nothing when it is whole or empty', () => {
    expect(roundUpCents(1234)).toBe(66);
    expect(roundUpCents(1201)).toBe(99);
    expect(roundUpCents(1200)).toBeNull();
    expect(roundUpCents(0)).toBeNull();
  });
});

describe('DonationDialog', () => {
  it('sets a preset amount in cents', () => {
    dialog();
    fireEvent.click(screen.getByRole('button', { name: '$5.00' }));
    expect(onSet).toHaveBeenCalledWith(500);
  });

  it('offers a round-up when the total is not whole, and not when it is', () => {
    dialog();
    fireEvent.click(screen.getByRole('button', { name: 'Round up ($0.66)' }));
    expect(onSet).toHaveBeenCalledWith(66);
  });

  it('hides the round-up for a whole-dollar total', () => {
    dialog({ saleCents: 1200 });
    expect(screen.queryByRole('button', { name: /round up/i })).toBeNull();
  });

  it('keys a custom amount, up to the cap', () => {
    dialog({ maxCents: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Custom amount' }));
    for (const key of ['2', '5', '0']) fireEvent.click(screen.getByRole('button', { name: key }));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onSet).toHaveBeenCalledWith(250);
  });

  it('refuses a custom amount over the cap', () => {
    dialog({ maxCents: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Custom amount' }));
    for (const key of ['9', '9', '9', '9', '9']) fireEvent.click(screen.getByRole('button', { name: key }));
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
  });

  it('says what is there and lets the cashier remove it; choosing again replaces', () => {
    dialog({ currentCents: 500 });
    expect(screen.getByText(/Now \$5\.00\. Choosing again replaces it\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove donation' }));
    expect(onRemove).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '$10.00' }));
    expect(onSet).toHaveBeenCalledWith(1000);
  });

  it('has no remove button when there is none, and uses the store label', () => {
    dialog({ label: 'Mission trip' });
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    expect(screen.getByText('Add mission trip')).toBeInTheDocument();
  });
});

describe('Cart with a donation', () => {
  it('lists its own line that can be removed, and counts it in the total', () => {
    const onRemoveDonation = vi.fn();
    render(
      <Cart items={[]} onUpdateQuantity={vi.fn()} onRemoveItem={vi.fn()} onCheckout={vi.fn()}
        donationCents={500} donationLabel="Donation" onRemoveDonation={onRemoveDonation} />
    );
    expect(screen.getByText('Donation')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove the $5.00 donation from the order' }));
    expect(onRemoveDonation).toHaveBeenCalled();
  });
});

describe('Receipt with a donation', () => {
  const settings = (note?: string) =>
    ({ storeName: 'Church Coffee', storeEmail: '', storePhone: '', taxRateDefault: 0, config: { donationReceiptNote: note } }) as Settings;
  const items = [
    { id: 'a', productId: 'p1', nameSnapshot: 'Flat White', quantity: 1, unitPrice: 3.5, lineDiscount: 0, lineTotal: 3.5, kind: 'item' },
    { id: 'b', productId: 'd', nameSnapshot: 'Donation', quantity: 1, unitPrice: 5, lineDiscount: 0, lineTotal: 5, kind: 'donation' },
  ] as OrderItem[];
  const order = { id: 'o1', createdAt: 0, subtotal: 8.5, discountTotal: 0, taxTotal: 0.35, total: 8.85, paymentMethod: 'cash' } as Order;

  it('prints it below the items and above tax, and subtotals only the items', () => {
    const { container } = render(<Receipt order={order} orderItems={items} settings={settings()} />);
    const text = container.textContent ?? '';
    expect(text).toContain('Subtotal:$3.50');
    expect(text.indexOf('Subtotal:')).toBeLessThan(text.indexOf('Donation:$5.00'));
    expect(text.indexOf('Donation:$5.00')).toBeLessThan(text.indexOf('Tax:'));
    // Not repeated among the items.
    expect(container.querySelectorAll('.font-semibold')).toHaveLength(1);
  });

  it('prints the admin note only when there is a donation', () => {
    render(<Receipt order={order} orderItems={items} settings={settings('No goods or services were provided.')} />);
    expect(screen.getByText('No goods or services were provided.')).toBeInTheDocument();
  });

  it('prints a donation-only sale: the gift, the note and a subtotal of $0.00 for items (T-72)', () => {
    const only = { ...order, subtotal: 5, taxTotal: 0, total: 5 } as Order;
    const { container } = render(<Receipt order={only} orderItems={items.slice(1)} settings={settings('No goods or services were provided.')} />);
    expect(container.textContent).toContain('Donation:$5.00');
    expect(container.textContent).toContain('Subtotal:$0.00');
    expect(screen.getByText('No goods or services were provided.')).toBeInTheDocument();
  });

  it('leaves the note off a sale without one', () => {
    render(<Receipt order={order} orderItems={items.slice(0, 1)} settings={settings('No goods or services were provided.')} />);
    expect(screen.queryByText('No goods or services were provided.')).toBeNull();
    expect(screen.queryByText(/Donation:/)).toBeNull();
  });
});

describe('DonationSettings', () => {
  it('parses presets to cents and refuses bad ones', () => {
    expect(parsePresets('1, 5, 10.50')).toEqual([100, 500, 1050]);
    expect(parsePresets('')).toEqual([]);
    expect(parsePresets('1, x')).toBeNull();
    expect(parsePresets('0')).toBeNull();
    expect(parsePresets('1.234')).toBeNull();
    expect(parsePresets('1,2,3,4,5,6,7,8,9')).toBeNull();
  });

  it('shows the defaults and reports each change', () => {
    const onChange = vi.fn();
    render(<DonationSettings config={undefined} onChange={onChange} />);
    expect(screen.getByLabelText(/Preset amounts/)).toHaveValue('1, 5, 10');
    expect(screen.getByLabelText(/Most one donation/)).toHaveValue(1000);
    expect(screen.getByLabelText('Receipt label')).toHaveValue('Donation');

    fireEvent.change(screen.getByLabelText(/Preset amounts/), { target: { value: '2, 20' } });
    expect(onChange).toHaveBeenLastCalledWith({ donationPresetsCents: [200, 2000] });
    fireEvent.change(screen.getByLabelText(/Most one donation/), { target: { value: '250' } });
    expect(onChange).toHaveBeenLastCalledWith({ donationMaxCents: 25_000 });
    fireEvent.change(screen.getByLabelText('Receipt label'), { target: { value: 'Gift' } });
    expect(onChange).toHaveBeenLastCalledWith({ donationLabel: 'Gift' });
    fireEvent.change(screen.getByLabelText(/Receipt note/), { target: { value: 'Thank you' } });
    expect(onChange).toHaveBeenLastCalledWith({ donationReceiptNote: 'Thank you' });
  });

  it('clears the note to null', () => {
    const onChange = vi.fn();
    render(<DonationSettings config={{ donationReceiptNote: 'Thank you' }} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText(/Receipt note/), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith({ donationReceiptNote: null });
  });

  it('does not save invalid presets or a zero cap', () => {
    const onChange = vi.fn();
    render(<DonationSettings config={{ donationMaxCents: 500 }} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText(/Preset amounts/), { target: { value: '1, nope' } });
    expect(screen.getByText(/Enter up to 8 amounts/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Most one donation/), { target: { value: '0' } });
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('donation in the cart sent to the server', () => {
  const base = { cart: [], appliedDiscounts: [], taxExemption: null, tip: null, giftSales: [], loyalty: null, paying: false };

  it('sends the amount only, and only when there is one', () => {
    expect(displayCartOf({ ...base, donation: 500 }).donation).toEqual({ amountCents: 500 });
    expect('donation' in displayCartOf({ ...base, donation: null })).toBe(false);
    expect('donation' in displayCartOf(base)).toBe(false);
  });

  it('can be queued offline, unlike a gift card sale', () => {
    const sale = { items: [], subtotal: 5, total: 5, paymentMethod: 'Cash', donation: { amountCents: 500 } } as CreateOrderRequest;
    expect(offlineSaleRefusal(sale)).toBeNull();
  });
});
