import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tenderTypesApi } from '../tenderTypes';

/** Each SDK method must hit the path and verb `backend/src/api/routes/tenderTypes.ts` serves. */
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ success: true, data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

const input = { name: 'Venmo', enabled: true, referenceMode: 'optional' as const, referenceLabel: 'Handle', cashierNote: null };

const cases: Array<[string, () => Promise<unknown>, string, string, unknown]> = [
  ['list', () => tenderTypesApi.list(), 'GET', '/api/tender-types', undefined],
  ['create', () => tenderTypesApi.create(input), 'POST', '/api/tender-types', input],
  ['update', () => tenderTypesApi.update('t1', { enabled: false }), 'PATCH', '/api/tender-types/t1', { enabled: false }],
  ['remove', () => tenderTypesApi.remove('t1'), 'DELETE', '/api/tender-types/t1', undefined],
];

describe('tenderTypesApi', () => {
  it.each(cases)('%s', async (_label, call, method, path, body) => {
    await call();
    const [url, init = {}] = fetchMock.mock.calls.at(-1) as [string, RequestInit?];
    expect(String(url).endsWith(path)).toBe(true);
    expect(init.method ?? 'GET').toBe(method);
    if (body === undefined) expect(init.body).toBeUndefined();
    else expect(JSON.parse(String(init.body))).toEqual(body);
  });
});
