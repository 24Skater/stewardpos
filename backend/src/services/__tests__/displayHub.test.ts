import { describe, it, expect, vi, beforeEach } from 'vitest';

let version = 0;
const stored = () => ({ version, updatedAt: 0, snapshot: { lines: [], subtotalCents: 0, discountCents: 0, taxCents: 0, tipCents: 0, totalCents: 0, tipPrompt: null, paymentStatus: 'cart' }, baseCents: 0, choice: null });
vi.mock('../database', () => ({ default: { getAdapter: () => ({ getDisplayState: async () => stored() }) } }));

const { subscribe, resetDisplayHub, MAX_STREAMS_PER_DISPLAY } = await import('../displayHub');

beforeEach(() => {
  resetDisplayHub();
  version = 1;
});

async function open(displayId: string) {
  const push = vi.fn();
  const close = vi.fn();
  const sub = await subscribe('rA', { displayId, isTouch: false, push, close });
  return { push, close, sub };
}

describe('stream cap per display', () => {
  it('closes the oldest stream when a third opens; the newest two keep receiving', async () => {
    const first = await open('d1');
    const second = await open('d1');
    const other = await open('d2');
    const third = await open('d1');

    expect(MAX_STREAMS_PER_DISPLAY).toBe(2);
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(second.close).not.toHaveBeenCalled();
    expect(third.close).not.toHaveBeenCalled();
    expect(other.close).not.toHaveBeenCalled();

    version = 2;
    for (const s of [first, second, third, other]) await s.sub.refresh();
    expect(second.push).toHaveBeenCalledTimes(2);
    expect(third.push).toHaveBeenCalledTimes(2);
    expect(other.push).toHaveBeenCalledTimes(2);
  });
});
