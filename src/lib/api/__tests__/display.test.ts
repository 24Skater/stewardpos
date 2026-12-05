import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { displayApi } from '../display';

/** Each SDK method must hit the path and verb `backend/src/api/routes/display.ts` and `registerDisplays.ts` serve. */
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

const cart = { items: [{ productId: 'p1', quantity: 1 }], paymentStatus: 'cart' as const };

const cases: Array<[string, () => Promise<unknown>, string, string, unknown]> = [
  ['list', () => displayApi.list('r1'), 'GET', '/api/registers/r1/displays', undefined],
  ['create', () => displayApi.create('r1', true), 'POST', '/api/registers/r1/displays', { isTouch: true }],
  ['set touch', () => displayApi.setTouch('r1', 'd1', false), 'PATCH', '/api/registers/r1/displays/d1', { isTouch: false }],
  ['revoke', () => displayApi.revoke('r1', 'd1'), 'POST', '/api/registers/r1/displays/d1/revoke', undefined],
  ['put cart', () => displayApi.putCart(cart), 'PUT', '/api/display/cart', cart],
  ['choice', () => displayApi.choice(), 'GET', '/api/display/choice', undefined],
];

describe('displayApi', () => {
  it.each(cases)('%s', async (_label, call, method, path, body) => {
    await call();

    const [url, init = {}] = fetchMock.mock.calls.at(-1) as [string, RequestInit?];
    expect(String(url).endsWith(path)).toBe(true);
    expect(init.method ?? 'GET').toBe(method);
    if (body === undefined) expect(init.body).toBeUndefined();
    else expect(JSON.parse(String(init.body))).toEqual(body);
  });
});
