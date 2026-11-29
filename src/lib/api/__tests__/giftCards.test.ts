import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { giftCardErrorMessage, giftCardsApi } from '../giftCards';
import { reportsApi } from '../reports';
import { ApiClientError } from '../../api-client';

/** Each SDK method must hit the path and verb `backend/src/api/routes/giftCards.ts` serves. */
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ success: true, data: [], meta: { total: 7, hasMore: true } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

const cases: Array<[string, () => Promise<unknown>, string, string, unknown]> = [
  ['lookup', () => giftCardsApi.lookup('CODE'), 'POST', '/api/gift-cards/lookup', { code: 'CODE' }],
  ['issue', () => giftCardsApi.issue(2500), 'POST', '/api/gift-cards', { amountCents: 2500 }],
  ['reload', () => giftCardsApi.reload('c1', 500), 'POST', '/api/gift-cards/c1/reload', { amountCents: 500 }],
  ['void', () => giftCardsApi.void('c1'), 'POST', '/api/gift-cards/c1/void', undefined],
  ['history', () => giftCardsApi.history('c1'), 'GET', '/api/gift-cards/c1/history', undefined],
  ['list', () => giftCardsApi.list({ limit: 10, offset: 20 }), 'GET', '/api/gift-cards?limit=10&offset=20', undefined],
  ['liability report', () => reportsApi.giftCardLiability({ from: '2026-01-01', to: '2026-01-31' }), 'GET', '/api/reports/gift-card-liability?from=2026-01-01&to=2026-01-31', undefined],
];

describe('giftCardsApi', () => {
  it.each(cases)('%s', async (_label, call, method, path, body) => {
    await call();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(path);
    expect(init.method).toBe(method);
    if (body === undefined) expect(init.body).toBeUndefined();
    else expect(JSON.parse(init.body as string)).toEqual(body);
  });

  it('returns a page with the total and whether more follow', async () => {
    expect(await giftCardsApi.list()).toEqual({ cards: [], total: 7, hasMore: true });
  });
});

describe('giftCardErrorMessage', () => {
  it('words a lockout with the wait in minutes', () => {
    const locked = new ApiClientError(429, 'x', undefined, { code: 'GIFT_CARD_LOCKED', data: { retryAfterSeconds: 61 } });
    expect(giftCardErrorMessage(locked)).toMatch(/Locked for about 2 minutes/);
    const one = new ApiClientError(429, 'x', undefined, { code: 'GIFT_CARD_LOCKED', data: { retryAfterSeconds: 30 } });
    expect(giftCardErrorMessage(one)).toMatch(/about 1 minute;/);
    expect(giftCardErrorMessage(new ApiClientError(429, 'x', undefined, { code: 'GIFT_CARD_LOCKED' }))).toMatch(/15 minutes/);
  });

  it('passes other server messages and falls back otherwise', () => {
    expect(giftCardErrorMessage(new ApiClientError(404, 'Gift card not found'))).toBe('Gift card not found');
    expect(giftCardErrorMessage(new ApiClientError(500, ''), 'fallback')).toBe('fallback');
    expect(giftCardErrorMessage(new Error('boom'))).toBe('boom');
    expect(giftCardErrorMessage('weird')).toBe('The gift card could not be checked');
  });
});
