import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { purchaseOrdersApi, vendorsApi } from '../purchaseOrders';
import { reportsApi } from '../reports';

/** Each SDK method must hit the path and verb `backend/src/api/routes/purchaseOrders.ts` serves. */
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ success: true, data: [], meta: { total: 3, hasMore: true } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

const po = { vendorId: 'v1', lines: [{ productId: 'p1', qtyOrdered: 2, unitCostCents: 250 }] };
const receive = [{ lineId: 'l1', qty: 2, unitCostCents: 260 }];

const cases: Array<[string, () => Promise<unknown>, string, string, unknown]> = [
  ['list vendors', () => vendorsApi.list(), 'GET', '/api/vendors', undefined],
  ['create vendor', () => vendorsApi.create({ name: 'Acme' }), 'POST', '/api/vendors', { name: 'Acme' }],
  ['update vendor', () => vendorsApi.update('v1', { phone: '555' }), 'PATCH', '/api/vendors/v1', { phone: '555' }],
  ['list orders', () => purchaseOrdersApi.list({ status: 'sent', limit: 10, offset: 20 }), 'GET', '/api/purchase-orders?status=sent&limit=10&offset=20', undefined],
  ['get order', () => purchaseOrdersApi.get('o1'), 'GET', '/api/purchase-orders/o1', undefined],
  ['suggested', () => purchaseOrdersApi.suggested(), 'GET', '/api/purchase-orders/suggested', undefined],
  ['create order', () => purchaseOrdersApi.create(po), 'POST', '/api/purchase-orders', po],
  ['send', () => purchaseOrdersApi.transition('o1', 'send'), 'POST', '/api/purchase-orders/o1/send', undefined],
  ['cancel', () => purchaseOrdersApi.transition('o1', 'cancel'), 'POST', '/api/purchase-orders/o1/cancel', undefined],
  ['close', () => purchaseOrdersApi.transition('o1', 'close'), 'POST', '/api/purchase-orders/o1/close', undefined],
  ['receive', () => purchaseOrdersApi.receive('o1', receive), 'POST', '/api/purchase-orders/o1/receive', { lines: receive }],
  ['email', () => purchaseOrdersApi.email('o1'), 'POST', '/api/purchase-orders/o1/email', undefined],
  ['pdf', () => purchaseOrdersApi.downloadPdf('o1'), 'GET', '/api/purchase-orders/o1/pdf', undefined],
  ['margin', () => reportsApi.marginByProduct({ from: '2026-01-01', to: '2026-01-31' }), 'GET', '/api/reports/margin-by-product?from=2026-01-01&to=2026-01-31', undefined],
];

describe('purchaseOrdersApi and vendorsApi', () => {
  it.each(cases)('%s', async (_label, call, method, path, body) => {
    await call();

    const [url, init = {}] = fetchMock.mock.calls.at(-1) as [string, RequestInit?];
    expect(String(url).endsWith(path)).toBe(true);
    expect(init.method ?? 'GET').toBe(method);
    if (body === undefined) expect(init.body).toBeUndefined();
    else expect(JSON.parse(String(init.body))).toEqual(body);
  });

  it('reads the page total from the list meta', async () => {
    expect(await purchaseOrdersApi.list()).toEqual({ purchaseOrders: [], total: 3, hasMore: true });
  });
});
