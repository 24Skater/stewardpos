import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { modifiersApi } from '../modifiers';

/** Each SDK method must hit the path and verb `backend/src/api/routes/modifiers.ts` serves. */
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

const group = { name: 'Milk', defaultMinSelections: 0, defaultMaxSelections: 1, defaultIsRequired: false };
const option = { name: 'Oat', priceDelta: 0.5, sortOrder: 0, isDefault: false, soldOut: false };
const binding = { groupId: 'g1', sortOrder: 0, overrideMin: null, overrideMax: null, overrideIsRequired: null };

const cases: Array<[string, () => Promise<unknown>, string, string, unknown]> = [
  ['list groups', () => modifiersApi.groups.list(), 'GET', '/api/admin/modifiers/groups', undefined],
  ['create group', () => modifiersApi.groups.create(group), 'POST', '/api/admin/modifiers/groups', group],
  ['update group', () => modifiersApi.groups.update('g1', { name: 'Dairy' }), 'PUT', '/api/admin/modifiers/groups/g1', { name: 'Dairy' }],
  ['delete group', () => modifiersApi.groups.remove('g1'), 'DELETE', '/api/admin/modifiers/groups/g1', undefined],
  ['create option', () => modifiersApi.options.create('g1', option), 'POST', '/api/admin/modifiers/groups/g1/options', option],
  ['update option', () => modifiersApi.options.update('o1', { soldOut: true }), 'PUT', '/api/admin/modifiers/options/o1', { soldOut: true }],
  ['delete option', () => modifiersApi.options.remove('o1'), 'DELETE', '/api/admin/modifiers/options/o1', undefined],
  ['product groups', () => modifiersApi.product.groups('p1'), 'GET', '/api/admin/modifiers/products/p1/groups', undefined],
  ['bind groups', () => modifiersApi.product.setGroups('p1', [binding]), 'PUT', '/api/admin/modifiers/products/p1/groups', { groups: [binding] }],
  ['sold out', () => modifiersApi.product.setSoldOut('p1', true), 'PUT', '/api/admin/modifiers/products/p1/sold-out', { soldOut: true }],
];

describe('modifiersApi', () => {
  it.each(cases)('%s', async (_label, call, method, path, body) => {
    await call();

    const [url, init = {}] = fetchMock.mock.calls.at(-1) as [string, RequestInit?];
    expect(String(url).endsWith(path)).toBe(true);
    expect(init.method ?? 'GET').toBe(method);
    if (body === undefined) expect(init.body).toBeUndefined();
    else expect(JSON.parse(String(init.body))).toEqual(body);
  });
});
