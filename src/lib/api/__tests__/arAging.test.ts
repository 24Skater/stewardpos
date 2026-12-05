import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportsApi } from '../reports';

/** The SDK must hit the path `backend/src/api/routes/reports.ts` serves. */
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ success: true, data: { asOf: '2026-06-30', buckets: {}, total: 0, customers: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe('reportsApi.arAging', () => {
  it('asks for the date given', async () => {
    await reportsApi.arAging('2026-06-30');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/reports/ar-aging?asOf=2026-06-30');
    expect(init.method).toBe('GET');
  });

  it('sends no query when no date is given', async () => {
    await reportsApi.arAging();
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe('/api/reports/ar-aging');
  });
});
