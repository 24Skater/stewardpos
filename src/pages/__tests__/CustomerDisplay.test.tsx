import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DisplaySnapshot } from '@/lib/api/display';

const hook = vi.hoisted(() => ({ useCustomerDisplay: vi.fn() }));
vi.mock('@/hooks/useCustomerDisplay', () => hook);

import CustomerDisplay from '../CustomerDisplay';

const idle: DisplaySnapshot = {
  lines: [], subtotalCents: 0, discountCents: 0, taxCents: 0, tipCents: 0, totalCents: 0, tipPrompt: null, paymentStatus: 'idle', thankYou: false,
  branding: { storeName: 'Corner Shop', logoUrl: '/uploads/logos/a.png' },
};
const sale: DisplaySnapshot = {
  ...idle,
  lines: [
    { name: 'Coffee', options: ['Large', 'Oat milk'], quantity: 2, unitPriceCents: 500, totalCents: 1000 },
    { name: 'Muffin', options: [], quantity: 1, unitPriceCents: 300, totalCents: 300 },
  ],
  subtotalCents: 1300, discountCents: 100, taxCents: 120, tipCents: 0, totalCents: 1320, paymentStatus: 'cart',
};
const prompt = { options: [{ presetBps: 1500, tipCents: 180 }, { presetBps: 2000, tipCents: 240 }], allowCustom: true, maxCustomCents: 1200 };

const pair = vi.fn();
const choose = vi.fn();
const show = (snapshot: DisplaySnapshot | null, connection = 'live') => hook.useCustomerDisplay.mockReturnValue({ snapshot, connection, pair, choose });

beforeEach(() => {
  pair.mockReset();
  choose.mockReset();
  choose.mockResolvedValue(undefined);
});

describe('CustomerDisplay', () => {
  it('shows the shop branding while idle', () => {
    show(idle);

    render(<CustomerDisplay />);

    expect(screen.getByText('Corner Shop')).toBeInTheDocument();
    expect(document.querySelector('img')?.getAttribute('src')).toBe('/uploads/logos/a.png');
  });

  it('shows the sale: lines, options, discount, tax and total, with no tip buttons for a read-only screen', () => {
    show(sale);

    render(<CustomerDisplay />);

    expect(screen.getByText('Coffee')).toBeInTheDocument();
    expect(screen.getByText('Large, Oat milk')).toBeInTheDocument();
    expect(screen.getByText('$10.00')).toBeInTheDocument();
    expect(screen.getByText('-$1.00')).toBeInTheDocument();
    expect(screen.getByText('$13.20')).toBeInTheDocument();
    expect(screen.queryByText('Add a tip?')).not.toBeInTheDocument();
  });

  it('shows the tip and a payment notice once they apply', () => {
    show({ ...sale, tipCents: 180, totalCents: 1500, paymentStatus: 'paying' });

    render(<CustomerDisplay />);

    expect(screen.getByText('Tip')).toBeInTheDocument();
    expect(screen.getByText('Processing payment...')).toBeInTheDocument();
  });

  it('shows the thank-you, then idle', () => {
    show({ ...idle, paymentStatus: 'paid', thankYou: true });

    const { rerender } = render(<CustomerDisplay />);
    expect(screen.getByText('Thank you')).toBeInTheDocument();

    show(idle);
    rerender(<CustomerDisplay />);
    expect(screen.queryByText('Thank you')).not.toBeInTheDocument();
  });

  it('says so while reconnecting', () => {
    show(idle, 'offline');

    render(<CustomerDisplay />);

    expect(screen.getByText('Reconnecting...')).toBeInTheDocument();
  });

  describe('tip prompt on a touch screen', () => {
    beforeEach(() => show({ ...sale, tipPrompt: prompt }));

    it('sends a preset as a choice', async () => {
      render(<CustomerDisplay />);

      fireEvent.click(screen.getByRole('button', { name: /20%/ }));

      await waitFor(() => expect(choose).toHaveBeenCalledWith({ presetBps: 2000 }));
    });

    it('sends a custom amount in cents, only within the offered limit', async () => {
      render(<CustomerDisplay />);
      const add = screen.getByRole('button', { name: 'Add tip' });
      const input = screen.getByLabelText('Other amount ($)');

      expect(add).toBeDisabled();
      fireEvent.change(input, { target: { value: '12.01' } });
      expect(add).toBeDisabled();
      fireEvent.change(input, { target: { value: '2.50' } });
      fireEvent.click(add);

      await waitFor(() => expect(choose).toHaveBeenCalledWith({ amountCents: 250 }));
    });

    it('shows the server refusal', async () => {
      choose.mockRejectedValueOnce(new Error('That tip is more than the sale'));
      render(<CustomerDisplay />);

      fireEvent.click(screen.getByRole('button', { name: /15%/ }));

      expect(await screen.findByRole('alert')).toHaveTextContent('That tip is more than the sale');
    });

    it('hides the prompt on No tip, and hides the custom field when the shop does not allow it', () => {
      const { unmount } = render(<CustomerDisplay />);
      fireEvent.click(screen.getByRole('button', { name: 'No tip' }));
      expect(screen.queryByText('Add a tip?')).not.toBeInTheDocument();
      unmount();

      show({ ...sale, tipPrompt: { ...prompt, allowCustom: false } });
      render(<CustomerDisplay />);
      expect(screen.queryByLabelText('Other amount ($)')).not.toBeInTheDocument();
    });
  });

  describe('unpaired', () => {
    it('pairs with the code typed', async () => {
      show(null, 'unpaired');
      pair.mockResolvedValue(undefined);
      render(<CustomerDisplay />);
      const submit = screen.getByRole('button', { name: 'Pair' });

      expect(submit).toBeDisabled();
      fireEvent.change(screen.getByLabelText('Pairing code'), { target: { value: 'ABCD-2345' } });
      fireEvent.click(submit);

      await waitFor(() => expect(pair).toHaveBeenCalledWith('ABCD-2345'));
    });

    it('shows why a code was refused', async () => {
      show(null, 'unpaired');
      pair.mockRejectedValue(new Error('That pairing code has expired'));
      render(<CustomerDisplay />);

      fireEvent.change(screen.getByLabelText('Pairing code'), { target: { value: 'ABCD-2345' } });
      fireEvent.click(screen.getByRole('button', { name: 'Pair' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('That pairing code has expired');
    });
  });
});
