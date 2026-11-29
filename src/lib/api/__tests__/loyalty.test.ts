import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isInsufficientPointsError, loyaltyApi, type LoyaltyProgramInput } from '../loyalty';
import { ApiClientError } from '../../api-client';

/** Each SDK method must hit the path and verb `backend/src/api/routes/loyalty.ts` serves. */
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

const program: LoyaltyProgramInput = {
  name: 'Rewards',
  pointsPerDollar: 1,
  pointsRedemptionRate: 100,
  minPointsRedemption: 100,
  tiers: [],
};

const cases: Array<[string, () => Promise<unknown>, string, string, unknown]> = [
  ['program', () => loyaltyApi.program(), 'GET', '/api/loyalty/program', undefined],
  ['save program', () => loyaltyApi.saveProgram(program), 'PUT', '/api/loyalty/program', program],
  ['lookup', () => loyaltyApi.lookup('c1'), 'GET', '/api/loyalty/customers/c1', undefined],
  ['set external id', () => loyaltyApi.setExternalId('c1', 'M-9'), 'PUT', '/api/loyalty/customers/c1/external-id', { externalId: 'M-9' }],
  ['clear external id', () => loyaltyApi.setExternalId('c1', null), 'PUT', '/api/loyalty/customers/c1/external-id', { externalId: null }],
];

describe('loyaltyApi', () => {
  it.each(cases)('%s', async (_label, call, method, path, body) => {
    await call();
    const [url, init = {}] = fetchMock.mock.calls.at(-1) as [string, RequestInit?];
    expect(String(url).endsWith(path)).toBe(true);
    expect(init.method ?? 'GET').toBe(method);
    if (body === undefined) expect(init.body).toBeUndefined();
    else expect(JSON.parse(String(init.body))).toEqual(body);
  });
});

describe('isInsufficientPointsError', () => {
  it('recognises only the 409 with the points code', () => {
    expect(isInsufficientPointsError(new ApiClientError(409, 'x', undefined, { code: 'LOYALTY_INSUFFICIENT_POINTS' }))).toBe(true);
    expect(isInsufficientPointsError(new ApiClientError(409, 'x', undefined, { code: 'OTHER' }))).toBe(false);
    expect(isInsufficientPointsError(new ApiClientError(403, 'x', undefined, { code: 'LOYALTY_INSUFFICIENT_POINTS' }))).toBe(false);
    expect(isInsufficientPointsError(new Error('x'))).toBe(false);
  });
});
