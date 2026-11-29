import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { timeClockApi } from '../timeClock';

/** Each SDK method must hit the path and verb `backend/src/api/routes/timeClock.ts` serves. */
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

const punch = { pin: '1234', eventLabel: 'Sunday', isVolunteer: true };
const edit = { clockOutAt: '2026-03-02T17:00:00.000Z', reason: 'Forgot to clock out', supervisorPin: '9999' };

const cases: Array<[string, () => Promise<unknown>, string, string, unknown]> = [
  ['clock in', () => timeClockApi.punch('clock-in', punch), 'POST', '/api/time-clock/clock-in', punch],
  ['clock out', () => timeClockApi.punch('clock-out', { pin: '1234' }), 'POST', '/api/time-clock/clock-out', { pin: '1234' }],
  ['break start', () => timeClockApi.punch('break-start', { pin: '1234' }), 'POST', '/api/time-clock/break-start', { pin: '1234' }],
  ['break end', () => timeClockApi.punch('break-end', { pin: '1234' }), 'POST', '/api/time-clock/break-end', { pin: '1234' }],
  ['entries', () => timeClockApi.entries(), 'GET', '/api/time-clock/entries', undefined],
  [
    'entries with a range',
    () => timeClockApi.entries({ userId: 'u1', from: '2026-03-02', to: '2026-03-08' }),
    'GET',
    '/api/time-clock/entries?userId=u1&from=2026-03-02&to=2026-03-08',
    undefined,
  ],
  ['edit', () => timeClockApi.editEntry('e1', edit), 'PATCH', '/api/time-clock/entries/e1', edit],
];

describe('timeClockApi', () => {
  it.each(cases)('%s', async (_label, call, method, path, body) => {
    await call();

    const [url, init = {}] = fetchMock.mock.calls.at(-1) as [string, RequestInit?];
    expect(String(url).endsWith(path)).toBe(true);
    expect(init.method ?? 'GET').toBe(method);
    if (body === undefined) expect(init.body).toBeUndefined();
    else expect(JSON.parse(String(init.body))).toEqual(body);
  });
});
