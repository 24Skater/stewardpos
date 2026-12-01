import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * The display hub with pricing mocked: what is under test is who sees what, not the arithmetic
 * (priceCart has its own suites). The mock returns a total derived from the items, so a test can
 * tell a server-priced number from anything the client might have sent.
 */
const adapter = { getSettings: vi.fn() };
vi.mock('../database', () => ({ default: { getAdapter: () => adapter } }));

const priceCart = vi.fn();
vi.mock('../cartPricing', () => ({ priceCart: (...args: unknown[]) => priceCart(...args) }));

import type { DisplayView } from '../displayHub';
const hub = await import('../displayHub');

const ACTOR = { mayGrantManualDiscount: false };
const ORG = '00000000-0000-0000-0000-000000000001';
const A = { orgId: ORG, registerId: 'reg-a', allowOpenPrice: false };
const B = { orgId: ORG, registerId: 'reg-b', allowOpenPrice: false };

const cart = (productId: string, paymentStatus: 'idle' | 'paying' | 'paid' = 'idle') => ({
  items: [{ productId, quantity: 1 }],
  giftCards: [],
  appliedDiscounts: [],
  paymentStatus,
});

const settings = (over: Record<string, unknown> = {}) => ({
  storeName: 'Corner Shop',
  logoUrl: '/uploads/logos/x.png',
  features: { tips: true },
  config: { tipPresetsBps: [1500, 2000] },
  ...over,
});

function subscriber(displayId: string, isTouch: boolean) {
  const sent: DisplayView[] = [];
  return { displayId, isTouch, sent, send: (v: DisplayView) => sent.push(v), close: vi.fn() };
}

beforeEach(() => {
  hub.resetDisplayHub();
  adapter.getSettings.mockReset().mockResolvedValue(settings());
  // Price: $10 per cart, 10% tax, tip validated like the real resolver would be.
  priceCart.mockReset().mockImplementation(async (items: { productId: string }[], _d: unknown, _a: unknown, options: { tip?: { presetBps?: number; amountCents?: number } }) => {
    const tipCents = options.tip?.presetBps ? Math.round((1000 * options.tip.presetBps) / 10000) : options.tip?.amountCents ?? 0;
    return {
      items: items.map((i) => ({ nameSnapshot: `Item ${i.productId}`, quantity: 1, lineTotal: 10 })),
      subtotal: 10, discountTotal: 0, taxTotal: 1, tip: tipCents / 100, total: 11 + tipCents / 100, netSalesCents: 1000,
    };
  });
});

afterEach(() => vi.useRealTimers());

/** Holds the next priceCart call open until `release()`; the call after it prices normally. */
function deferNextPricing() {
  const base = priceCart.getMockImplementation()!;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  priceCart.mockImplementationOnce(async (...args: unknown[]) => {
    await gate;
    return base(...args);
  });
  return release;
}

describe('concurrent pushes and tips', () => {
  it('does not let a slow tip overwrite a newer paying cart or bring the prompt back mid-tender', async () => {
    const touch = subscriber('d1', true);
    await hub.subscribe(A, touch);
    await hub.updateCart(A, cart('p1'), ACTOR);

    const release = deferNextPricing();
    const tipping = hub.setTip(A, { presetBps: 1500 }).catch((e: Error) => e);
    const paying = hub.updateCart(A, cart('p1', 'paying'), ACTOR);
    release();

    await tipping;
    await paying;
    expect(touch.sent.at(-1)).toMatchObject({ paymentStatus: 'paying', tipPrompt: null });
    await expect(hub.setTip(A, { presetBps: 2000 })).rejects.toThrow('no open sale');
  });

  it('keeps a tip chosen while a cart push was still pricing', async () => {
    await hub.updateCart(A, cart('p1'), ACTOR);
    const release = deferNextPricing();
    const pushing = hub.updateCart(A, cart('p1'), ACTOR);
    const tipping = hub.setTip(A, { presetBps: 2000 });
    release();
    await pushing;
    await tipping;
    expect(hub.currentTip(A)).toEqual({ presetBps: 2000 });
    const again = await hub.updateCart(A, cart('p1'), ACTOR);
    expect(again.tip).toEqual({ presetBps: 2000 });
  });

  it('applies pushes in arrival order, so a stale cart cannot win', async () => {
    const sub = subscriber('d1', false);
    await hub.subscribe(A, sub);
    const release = deferNextPricing();
    const first = hub.updateCart(A, cart('old'), ACTOR);
    const second = hub.updateCart(A, cart('new'), ACTOR);
    release();
    await Promise.all([first, second]);
    expect(sub.sent.at(-1)?.lines[0].name).toBe('Item new');
  });

  it('thanks the customer from the last pricing when pricing the finished cart fails', async () => {
    const sub = subscriber('d1', false);
    await hub.subscribe(A, sub);
    await hub.updateCart(A, cart('p1'), ACTOR);
    priceCart.mockRejectedValueOnce(new Error('catalog down'));
    await hub.updateCart(A, cart('p1', 'paid'), ACTOR);
    expect(sub.sent.at(-1)).toMatchObject({ thankYou: true });
  });
});

describe('tips switch and stream limits', () => {
  it('takes a tips switch-off into account at the next tip, not the next cart push', async () => {
    await hub.updateCart(A, cart('p1'), ACTOR);
    adapter.getSettings.mockResolvedValue(settings({ features: {} }));
    await expect(hub.setTip(A, { presetBps: 1500 })).rejects.toThrow('Tips are not enabled');
  });

  it('closes the oldest stream when one display opens a third', async () => {
    const subs = [subscriber('d1', false), subscriber('d1', false), subscriber('d1', false)];
    for (const s of subs) await hub.subscribe(A, s);
    expect(hub.subscriberCount(A)).toBe(2);
    expect(subs[0].close).toHaveBeenCalled();
    expect(subs[1].close).not.toHaveBeenCalled();
    // Another display on the same register is not affected.
    await hub.subscribe(A, subscriber('d2', false));
    expect(hub.subscriberCount(A)).toBe(3);
  });
});

describe('display hub', () => {
  it('pushes the server-priced cart to a subscribed display when the register changes it', async () => {
    const sub = subscriber('d1', false);
    await hub.subscribe(A, sub);
    expect(sub.sent[0]).toMatchObject({ lines: [], totalCents: 0, paymentStatus: 'idle', thankYou: false, brand: { storeName: 'Corner Shop' } });

    await hub.updateCart(A, cart('p1'), ACTOR);
    expect(sub.sent).toHaveLength(2);
    expect(sub.sent[1]).toMatchObject({ lines: [{ name: 'Item p1', quantity: 1, lineTotalCents: 1000 }], subtotalCents: 1000, taxCents: 100, totalCents: 1100 });
  });

  it('never sends one register\'s cart to another register\'s stream', async () => {
    const onA = subscriber('d1', false);
    const onB = subscriber('d2', false);
    await hub.subscribe(A, onA);
    await hub.subscribe(B, onB);

    await hub.updateCart(A, cart('secret'), ACTOR);
    expect(onA.sent.at(-1)?.lines).toHaveLength(1);
    expect(onB.sent).toHaveLength(1);
    expect(JSON.stringify(onB.sent)).not.toContain('secret');
  });

  it('keeps the same register id in another org apart', async () => {
    const other = { ...A, orgId: '00000000-0000-0000-0000-0000000000ff' };
    const sub = subscriber('d1', false);
    await hub.subscribe(other, sub);
    await hub.updateCart(A, cart('p1'), ACTOR);
    expect(sub.sent).toHaveLength(1);
  });

  it('shows the tip prompt only to a touch display with tips on', async () => {
    const touch = subscriber('d1', true);
    const plain = subscriber('d2', false);
    await hub.subscribe(A, touch);
    await hub.subscribe(A, plain);
    await hub.updateCart(A, cart('p1'), ACTOR);
    expect(touch.sent.at(-1)?.tipPrompt).toEqual({
      presets: [{ bps: 1500, cents: 150 }, { bps: 2000, cents: 200 }],
      allowCustom: true,
      selectedCents: 0,
    });
    expect(plain.sent.at(-1)?.tipPrompt).toBeNull();

    adapter.getSettings.mockResolvedValue(settings({ features: {} }));
    await hub.updateCart(A, cart('p1'), ACTOR);
    expect(touch.sent.at(-1)?.tipPrompt).toBeNull();
  });

  it('prices a chosen tip on the server and keeps it for the register to read', async () => {
    const touch = subscriber('d1', true);
    await hub.subscribe(A, touch);
    await hub.updateCart(A, cart('p1'), ACTOR);

    await hub.setTip(A, { presetBps: 2000 });
    expect(hub.currentTip(A)).toEqual({ presetBps: 2000 });
    expect(touch.sent.at(-1)).toMatchObject({ tipCents: 200, totalCents: 1300 });

    await hub.setTip(A, { presetBps: 0 });
    expect(hub.currentTip(A)).toBeNull();
    expect(touch.sent.at(-1)?.tipCents).toBe(0);
  });

  it('refuses a tip with no open sale, with tips off, and a custom tip above the sale', async () => {
    await expect(hub.setTip(A, { presetBps: 1500 })).rejects.toThrow('no open sale');

    await hub.updateCart(A, cart('p1'), ACTOR);
    await expect(hub.setTip(A, { amountCents: 1001 })).rejects.toThrow('more than the sale');
    await expect(hub.setTip(A, { amountCents: 1000 })).resolves.toEqual({ amountCents: 1000 });

    adapter.getSettings.mockResolvedValue(settings({ features: {} }));
    await hub.updateCart(A, cart('p1'), ACTOR);
    await expect(hub.setTip(A, { presetBps: 1500 })).rejects.toThrow('Tips are not enabled');
  });

  it('drops a remembered tip that the server no longer accepts', async () => {
    await hub.updateCart(A, cart('p1'), ACTOR);
    await hub.setTip(A, { presetBps: 1500 });
    const { ValidationError } = await import('../../utils/errors');
    priceCart.mockImplementationOnce(async () => {
      throw new ValidationError('That tip percentage is not offered');
    });
    const result = await hub.updateCart(A, cart('p1'), ACTOR);
    expect(result.tip).toBeNull();
  });

  it('shows thank you after payment and goes back to idle on its own', async () => {
    vi.useFakeTimers();
    const sub = subscriber('d1', true);
    await hub.subscribe(A, sub);
    await hub.updateCart(A, cart('p1', 'paid'), ACTOR);
    expect(sub.sent.at(-1)).toMatchObject({ thankYou: true, paymentStatus: 'paid', tipPrompt: null });

    // The register clearing its cart right after the sale must not cut the thank-you short.
    await hub.updateCart(A, { items: [], giftCards: [], appliedDiscounts: [], paymentStatus: 'idle' }, ACTOR);
    expect(sub.sent.at(-1)).toMatchObject({ thankYou: true });

    vi.advanceTimersByTime(hub.THANK_YOU_MS + 1);
    expect(sub.sent.at(-1)).toMatchObject({ thankYou: false, paymentStatus: 'idle', lines: [] });
  });

  it('goes idle when the register sends an empty cart', async () => {
    const sub = subscriber('d1', false);
    await hub.subscribe(A, sub);
    await hub.updateCart(A, cart('p1'), ACTOR);
    await hub.updateCart(A, { items: [], giftCards: [], appliedDiscounts: [], paymentStatus: 'idle' }, ACTOR);
    expect(sub.sent.at(-1)).toMatchObject({ lines: [], totalCents: 0 });
  });

  it('stops delivering after unsubscribe and closes a revoked display', async () => {
    const sub = subscriber('d1', false);
    const unsubscribe = await hub.subscribe(A, sub);
    expect(hub.subscriberCount(A)).toBe(1);
    hub.closeDisplay('d1');
    expect(sub.close).toHaveBeenCalled();

    unsubscribe();
    expect(hub.subscriberCount(A)).toBe(0);
    await hub.updateCart(A, cart('p1'), ACTOR);
    expect(sub.sent).toHaveLength(1);
  });
});
