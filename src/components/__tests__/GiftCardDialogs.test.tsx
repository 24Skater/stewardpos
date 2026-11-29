import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const lookup = vi.fn();
const reload = vi.fn();
const voidCard = vi.fn();

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, giftCardsApi: { lookup: (c: string) => lookup(c), reload: (...a: unknown[]) => reload(...a), void: (id: string) => voidCard(id) } };
});

const { default: GiftCardBalanceDialog } = await import('../GiftCardBalanceDialog');
const { default: GiftCardCodesDialog } = await import('../GiftCardCodesDialog');
const { default: GiftCardSellDialog } = await import('../GiftCardSellDialog');
const { default: Cart } = await import('../Cart');
const { default: GiftCardLiabilityReport } = await import('../reports/GiftCardLiabilityReport');
const { ApiClientError } = await import('@/lib/api-client');

const CARD = { id: 'c1', last4: 'WXYZ', status: 'active', balanceCents: 2500, expiresAt: null };

beforeEach(() => {
  lookup.mockReset();
  reload.mockReset();
  voidCard.mockReset();
});

describe('GiftCardBalanceDialog', () => {
  const open = (canManage: boolean) => render(<GiftCardBalanceDialog open canManage={canManage} onClose={vi.fn()} />);
  const check = async () => {
    fireEvent.change(screen.getByLabelText('Gift card code'), { target: { value: 'abcd' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await screen.findByTestId('gift-card-result');
  };

  it('shows last four, balance and status, and hides reload and void without discounts.write', async () => {
    lookup.mockResolvedValue(CARD);
    open(false);
    await check();
    expect(lookup).toHaveBeenCalledWith('ABCD');
    expect(screen.getByText('Card ending WXYZ')).toBeInTheDocument();
    expect(screen.getByText('$25.00')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Void card' })).not.toBeInTheDocument();
  });

  it('lets a manager reload and void', async () => {
    lookup.mockResolvedValue(CARD);
    reload.mockResolvedValue({ ...CARD, balanceCents: 3500 });
    voidCard.mockResolvedValue({ ...CARD, status: 'void', balanceCents: 0 });
    open(true);
    await check();

    fireEvent.change(screen.getByLabelText('Add value ($)'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(await screen.findByText('$35.00')).toBeInTheDocument();
    expect(reload).toHaveBeenCalledWith('c1', 1000);

    fireEvent.click(screen.getByRole('button', { name: 'Void card' }));
    await waitFor(() => expect(voidCard).toHaveBeenCalledWith('c1'));
    expect(await screen.findByText('$0.00')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
  });

  it('refuses a reload with no amount, and shows the lockout message', async () => {
    lookup.mockResolvedValue(CARD);
    open(true);
    await check();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter an amount to add');
    expect(reload).not.toHaveBeenCalled();

    lookup.mockRejectedValue(new ApiClientError(429, 'x', undefined, { code: 'GIFT_CARD_LOCKED', data: { retryAfterSeconds: 900 } }));
    fireEvent.change(screen.getByLabelText('Gift card code'), { target: { value: 'bad' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/15 minutes/));
  });
});

describe('GiftCardCodesDialog', () => {
  it('shows each code and prints through a bare window with text nodes', () => {
    const doc = document.implementation.createHTMLDocument('print');
    const print = vi.fn();
    vi.spyOn(window, 'open').mockReturnValue({ document: doc, print } as unknown as Window);
    const onClose = vi.fn();
    render(<GiftCardCodesDialog cards={[{ id: 'a', code: 'AAAA-BBBB-CCCC-DDDD', last4: 'DDDD', amountCents: 2500, expiresAt: null }]} onClose={onClose} />);

    expect(screen.getByTestId('gift-card-code')).toHaveTextContent('AAAA-BBBB-CCCC-DDDD');
    fireEvent.click(screen.getByRole('button', { name: /print/i }));
    expect(print).toHaveBeenCalled();
    expect(doc.body.textContent).toContain('AAAA-BBBB-CCCC-DDDD');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('does nothing when the print window is blocked, and renders nothing with no cards', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const { rerender } = render(<GiftCardCodesDialog cards={[{ id: 'a', code: 'X', last4: 'X', balanceCents: 100, expiresAt: null }]} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /print/i }));
    rerender(<GiftCardCodesDialog cards={[]} onClose={vi.fn()} />);
    expect(screen.queryByTestId('gift-card-code')).not.toBeInTheDocument();
  });
});

describe('GiftCardSellDialog', () => {
  it('adds a preset and closes through the dialog', () => {
    const onAdd = vi.fn();
    const onClose = vi.fn();
    render(<GiftCardSellDialog open presetsCents={[1000]} onAdd={onAdd} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: '$10.00' }));
    expect(onAdd).toHaveBeenCalledWith(1000);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('can back out of the custom pad', async () => {
    render(<GiftCardSellDialog open presetsCents={[1000]} onAdd={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Custom amount' }));
    fireEvent.click(await screen.findByRole('button', { name: /cancel/i }));
    expect(await screen.findByRole('button', { name: '$10.00' })).toBeInTheDocument();
  });
});

describe('Cart with gift cards', () => {
  it('lists a card line that can be removed and counts it in the total', () => {
    const onRemoveGiftCard = vi.fn();
    const onCheckout = vi.fn();
    render(<Cart items={[]} onUpdateQuantity={vi.fn()} onRemoveItem={vi.fn()} onCheckout={onCheckout} giftCardsCents={[2500]} onRemoveGiftCard={onRemoveGiftCard} />);

    expect(screen.getByText('Gift card')).toBeInTheDocument();
    expect(screen.getAllByText('$25.00').length).toBeGreaterThan(1);
    fireEvent.click(screen.getByRole('button', { name: 'Remove the $25.00 gift card from the order' }));
    expect(onRemoveGiftCard).toHaveBeenCalledWith(0);
    fireEvent.click(screen.getByRole('button', { name: /checkout/i }));
    expect(onCheckout).toHaveBeenCalled();
  });
});

describe('GiftCardLiabilityReport', () => {
  const data = { outstanding: 123.45, issued: 200, reloaded: 10, redeemed: 50, voided: 5, expired: 2.5, adjusted: 1 };

  it('shows outstanding and each movement', () => {
    render(<GiftCardLiabilityReport data={data} loading={false} error={null} />);
    expect(screen.getByTestId('gift-card-outstanding')).toHaveTextContent('$123.45');
    expect(screen.getByText('Redeemed').nextSibling).toHaveTextContent('$50.00');
    expect(screen.getByText('Expired').nextSibling).toHaveTextContent('$2.50');
  });

  it('renders loading, error and empty states', () => {
    const { rerender, container } = render(<GiftCardLiabilityReport data={null} loading error={null} />);
    expect(screen.getByText('Loading report')).toBeInTheDocument();
    rerender(<GiftCardLiabilityReport data={null} loading={false} error="boom" />);
    expect(screen.getByRole('alert')).toHaveTextContent('boom');
    rerender(<GiftCardLiabilityReport data={null} loading={false} error={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
