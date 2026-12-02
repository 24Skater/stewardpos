import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { membershipsApi } from '../memberships';

/** Each SDK method must hit the path and verb `backend/src/api/routes/memberships.ts` serves. */
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(
    async () => new Response(JSON.stringify({ success: true, data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

const plan = { name: 'Family', priceCents: 5000, interval: 'month' as const };
const base = '/api/admin/memberships';

const cases: Array<[string, () => Promise<unknown>, string, string, unknown]> = [
  ['list plans', () => membershipsApi.listPlans(), 'GET', `${base}/plans`, undefined],
  ['create plan', () => membershipsApi.createPlan(plan), 'POST', `${base}/plans`, plan],
  ['update plan', () => membershipsApi.updatePlan('p1', { active: false }), 'PUT', `${base}/plans/p1`, { active: false }],
  ['list members', () => membershipsApi.listSubscriptions({ status: 'past_due' }), 'GET', `${base}/subscriptions?status=past_due`, undefined],
  ['list all members', () => membershipsApi.listSubscriptions(), 'GET', `${base}/subscriptions`, undefined],
  ['enrol', () => membershipsApi.enrol({ customerId: 'c1', planId: 'p1' }), 'POST', `${base}/subscriptions`, { customerId: 'c1', planId: 'p1' }],
  ['pause', () => membershipsApi.act('s1', 'pause'), 'POST', `${base}/subscriptions/s1/pause`, undefined],
  ['resume', () => membershipsApi.act('s1', 'resume'), 'POST', `${base}/subscriptions/s1/resume`, undefined],
  ['cancel', () => membershipsApi.act('s1', 'cancel'), 'POST', `${base}/subscriptions/s1/cancel`, undefined],
  ['pay', () => membershipsApi.pay('s1', { method: 'cash' }), 'POST', `${base}/subscriptions/s1/payments`, { method: 'cash' }],
];

describe('membershipsApi', () => {
  it.each(cases)('%s', async (_label, call, method, path, body) => {
    await call();

    const [url, init = {}] = fetchMock.mock.calls.at(-1) as [string, RequestInit?];
    expect(String(url).endsWith(path)).toBe(true);
    expect(init.method ?? 'GET').toBe(method);
    if (body === undefined) expect(init.body).toBeUndefined();
    else expect(JSON.parse(String(init.body))).toEqual(body);
  });
});
