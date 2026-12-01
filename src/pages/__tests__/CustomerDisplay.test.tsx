import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DisplayView } from '@/lib/api';

/** The customer screen: pairs with a code, shows the server's view, tips only on a paired touch display. */
const { pairDisplay, sendDisplayTip, streamDisplay } = vi.hoisted(() => ({
  pairDisplay: vi.fn(), sendDisplayTip: vi.fn(), streamDisplay: vi.fn(),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  pairDisplay, sendDisplayTip, streamDisplay,
}));

const CustomerDisplay = (await import('../CustomerDisplay')).default;
const { DisplayAuthError, DISPLAY_CHANNEL } = await import('@/lib/api');

const IDLE: DisplayView = {
  lines: [], subtotalCents: 0, discountCents: 0, taxCents: 0, tipCents: 0, totalCents: 0,
  tipPrompt: null, paymentStatus: 'idle', thankYou: false, brand: { storeName: 'Corner Shop', logoUrl: '/uploads/logos/l.png' },
};
const CART: DisplayView = {
  ...IDLE,
  lines: [{ name: 'Mug', quantity: 2, lineTotalCents: 2000 }],
  subtotalCents: 2000, taxCents: 160, totalCents: 2160,
  tipPrompt: { presets: [{ bps: 1500, cents: 300 }], allowCustom: true, selectedCents: 0 },
};

let emit: (view: DisplayView) => void;

beforeEach(() => {
  localStorage.clear();
  window.history.pushState({}, '', '/display');
  pairDisplay.mockReset();
  sendDisplayTip.mockReset().mockResolvedValue(undefined);
  streamDisplay.mockReset().mockImplementation(async (_token: string, onView: (v: DisplayView) => void, signal: AbortSignal) => {
    emit = onView;
    onView(IDLE);
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
  });
});
afterEach(() => vi.useRealTimers());

describe('pairing', () => {
  it('asks for a code, keeps the token, then streams', async () => {
    pairDisplay.mockResolvedValue({ token: 'sdt_tok', isTouch: true });
    render(<CustomerDisplay />);
    fireEvent.change(screen.getByLabelText('Pairing code'), { target: { value: 'abcd-2345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pair' }));

    expect(await screen.findByText('Corner Shop')).toBeTruthy();
    expect(pairDisplay).toHaveBeenCalledWith('abcd-2345');
    expect(localStorage.getItem('steward-display-token')).toBe('sdt_tok');
    expect(streamDisplay.mock.calls[0][0]).toBe('sdt_tok');
  });

  it('shows why a code failed', async () => {
    pairDisplay.mockRejectedValue(new Error('That pairing code has expired'));
    render(<CustomerDisplay />);
    fireEvent.change(screen.getByLabelText('Pairing code'), { target: { value: 'ABCD2345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pair' }));
    expect((await screen.findByRole('alert')).textContent).toContain('expired');
  });

  it('forgets a revoked token and asks for a new code', async () => {
    localStorage.setItem('steward-display-token', 'sdt_old');
    streamDisplay.mockRejectedValue(new DisplayAuthError('revoked'));
    render(<CustomerDisplay />);
    expect(await screen.findByLabelText('Pairing code')).toBeTruthy();
    expect(localStorage.getItem('steward-display-token')).toBeNull();
  });
});

describe('a paired display', () => {
  beforeEach(() => localStorage.setItem('steward-display-token', 'sdt_tok'));

  it('goes from idle branding to the live cart to a thank you', async () => {
    render(<CustomerDisplay />);
    expect(await screen.findByText('Corner Shop')).toBeTruthy();

    act(() => emit(CART));
    expect(screen.getByText('Mug')).toBeTruthy();
    expect(screen.getByText('$21.60')).toBeTruthy();

    act(() => emit({ ...CART, paymentStatus: 'paid', thankYou: true, tipPrompt: null }));
    expect(screen.getByText('Thank you')).toBeTruthy();

    act(() => emit(IDLE));
    expect(screen.queryByText('Thank you')).toBeNull();
  });

  it('sends the chosen tip with its token, and reports a refusal', async () => {
    render(<CustomerDisplay />);
    await screen.findByText('Corner Shop');
    act(() => emit(CART));

    fireEvent.click(screen.getByRole('button', { name: /15%/ }));
    expect(sendDisplayTip).toHaveBeenCalledWith('sdt_tok', { presetBps: 1500 });

    sendDisplayTip.mockRejectedValueOnce(new Error('That tip is more than the sale'));
    fireEvent.change(screen.getByLabelText('Custom tip in dollars'), { target: { value: '99' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(sendDisplayTip).toHaveBeenLastCalledWith('sdt_tok', { amountCents: 9900 });
    expect((await screen.findByRole('alert')).textContent).toContain('more than the sale');
  });

  it('offers no tip buttons when the server sends no prompt (tips off or not a touch screen)', async () => {
    render(<CustomerDisplay />);
    await screen.findByText('Corner Shop');
    act(() => emit({ ...CART, tipPrompt: null }));
    expect(screen.queryByRole('button', { name: /15%/ })).toBeNull();
  });
});

describe('the same-browser fallback', () => {
  it('follows the register window over BroadcastChannel and never offers tips', async () => {
    window.history.pushState({}, '', '/display?local=1');
    render(<CustomerDisplay />);
    expect(screen.queryByLabelText('Pairing code')).toBeNull();
    expect(streamDisplay).not.toHaveBeenCalled();

    const sender = new BroadcastChannel(DISPLAY_CHANNEL);
    sender.postMessage(CART);
    await waitFor(() => expect(screen.getByText('Mug')).toBeTruthy());
    expect(screen.queryByRole('button', { name: /15%/ })).toBeNull();
    sender.close();
  });
});
