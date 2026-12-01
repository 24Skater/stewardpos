import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MAX_STREAMS_PER_DISPLAY, resetDisplayHub, subscribe, withRegisterLock } from '../displayHub';

beforeEach(() => {
  resetDisplayHub();
});

describe('withRegisterLock', () => {
  it('runs calls for one register in order even when an earlier one is slower', async () => {
    const order: string[] = [];
    const slow = withRegisterLock('r1', async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push('slow');
    });
    const fast = withRegisterLock('r1', async () => {
      order.push('fast');
    });
    await Promise.all([slow, fast]);
    expect(order).toEqual(['slow', 'fast']);
  });

  it('does not let one failure block the next call, and rejects only its own caller', async () => {
    const failed = withRegisterLock('r1', async () => {
      throw new Error('boom');
    });
    const next = withRegisterLock('r1', async () => 'ok');
    await expect(failed).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ok');
  });

  it('does not make different registers wait for each other', async () => {
    let release = (): void => undefined;
    const held = withRegisterLock('r1', () => new Promise<void>((resolve) => (release = resolve)));
    await expect(withRegisterLock('r2', async () => 'free')).resolves.toBe('free');
    release();
    await held;
  });
});

describe('subscribe', () => {
  it('closes the oldest stream when a display opens more than the cap', () => {
    const closed: number[] = [];
    for (let n = 1; n <= MAX_STREAMS_PER_DISPLAY + 1; n++) {
      subscribe('r1', { displayId: 'd1', isTouch: false, push: vi.fn(), close: () => closed.push(n) });
    }
    expect(closed).toEqual([1]);
  });

  it('leaves another display on the same register alone', () => {
    const close = vi.fn();
    subscribe('r1', { displayId: 'other', isTouch: false, push: vi.fn(), close });
    for (let n = 0; n < MAX_STREAMS_PER_DISPLAY + 1; n++) {
      subscribe('r1', { displayId: 'd1', isTouch: false, push: vi.fn(), close: vi.fn() });
    }
    expect(close).not.toHaveBeenCalled();
  });
});
