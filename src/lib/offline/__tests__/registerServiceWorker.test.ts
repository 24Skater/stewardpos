import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerServiceWorker } from '../registerServiceWorker';

function stubServiceWorker() {
  const register = vi.fn().mockResolvedValue({});
  Object.defineProperty(navigator, 'serviceWorker', { value: { register }, configurable: true });
  return register;
}

afterEach(() => {
  // @ts-expect-error test cleanup
  delete navigator.serviceWorker;
});

describe('registerServiceWorker', () => {
  it('does nothing outside production builds', () => {
    const register = stubServiceWorker();
    registerServiceWorker(false);
    window.dispatchEvent(new Event('load'));
    expect(register).not.toHaveBeenCalled();
  });

  it('registers /sw.js on load in production', () => {
    const register = stubServiceWorker();
    registerServiceWorker(true);
    window.dispatchEvent(new Event('load'));
    expect(register).toHaveBeenCalledWith('/sw.js');
  });

  it('is a no-op when the browser has no service workers', () => {
    expect(() => registerServiceWorker(true)).not.toThrow();
  });

  it('swallows a registration failure', async () => {
    const register = stubServiceWorker();
    register.mockRejectedValue(new Error('nope'));
    registerServiceWorker(true);
    window.dispatchEvent(new Event('load'));
    await Promise.resolve();
    expect(register).toHaveBeenCalled();
  });
});
