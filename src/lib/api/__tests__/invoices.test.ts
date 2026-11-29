import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoicesApi, parseInvoiceNumber } from '../invoices';
import { quotesApi } from '../quotes';

/** Each SDK method must hit the path and verb `routes/invoices.ts` and `routes/quotes.ts` serve. */
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ success: true, data: {}, meta: { total: 7, hasMore: true } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

const pay = { method: 'cash' as const, amountCents: 1250, reference: 'r1' };
const fromQuote = { quoteId: 'q1', depositCents: 5000 };

const cases: Array<[string, () => Promise<unknown>, string, string, unknown]> = [
  ['get', () => invoicesApi.get('i1'), 'GET', '/api/invoices/i1', undefined],
  ['from quote', () => invoicesApi.fromQuote(fromQuote), 'POST', '/api/invoices/from-quote', fromQuote],
  ['record payment', () => invoicesApi.recordPayment('i1', pay), 'POST', '/api/invoices/i1/payments', pay],
  ['void', () => invoicesApi.void('i1'), 'POST', '/api/invoices/i1/void', undefined],
  ['send invoice', () => invoicesApi.send('i1'), 'POST', '/api/invoices/i1/send', undefined],
  ['pdf invoice', () => invoicesApi.downloadPdf('i1'), 'GET', '/api/invoices/i1/pdf', undefined],
  ['send quote', () => quotesApi.send('q1'), 'POST', '/api/quotes/q1/send', undefined],
  ['pdf quote', () => quotesApi.downloadPdf('q1'), 'GET', '/api/quotes/q1/pdf', undefined],
];

describe('invoicesApi', () => {
  it.each(cases)('%s', async (_label, call, method, path, body) => {
    await call();

    const [url, init = {}] = fetchMock.mock.calls.at(-1) as [string, RequestInit?];
    expect(String(url).endsWith(path)).toBe(true);
    expect(init.method ?? 'GET').toBe(method);
    if (body === undefined) expect(init.body).toBeUndefined();
    else expect(JSON.parse(String(init.body))).toEqual(body);
  });

  it('lists with filters and reads the page meta', async () => {
    const page = await invoicesApi.list({ status: 'overdue', number: 12, limit: 25, offset: 50 });

    const [url] = fetchMock.mock.calls.at(-1) as [string];
    expect(url).toContain('/api/invoices?');
    expect(url).toContain('status=overdue');
    expect(url).toContain('number=12');
    expect(url).toContain('offset=50');
    expect(page.total).toBe(7);
    expect(page.hasMore).toBe(true);
  });

  it('builds the pdf urls', () => {
    expect(invoicesApi.pdfUrl('i1')).toBe('/api/invoices/i1/pdf');
    expect(quotesApi.pdfUrl('q1')).toBe('/api/quotes/q1/pdf');
  });

  it('throws the server message when a pdf request fails', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
    );

    await expect(invoicesApi.downloadPdf('nope')).rejects.toThrow('Not found');
  });

  it('returns the pdf bytes as a blob', async () => {
    fetchMock.mockResolvedValueOnce(new Response('%PDF-1.4', { status: 200, headers: { 'Content-Type': 'application/pdf' } }));

    const blob = await invoicesApi.downloadPdf('i1');

    expect(await blob.text()).toBe('%PDF-1.4');
  });
});

describe('parseInvoiceNumber', () => {
  it.each([
    ['INV-000123', 123],
    ['inv-7', 7],
    [' 42 ', 42],
    ['000009', 9],
  ])('reads %s', (input, expected) => {
    expect(parseInvoiceNumber(input)).toBe(expected);
  });

  it.each(['', 'abc', '0', 'INV-', '12x', '-5'])('rejects %j', (input) => {
    expect(parseInvoiceNumber(input)).toBeNull();
  });
});
