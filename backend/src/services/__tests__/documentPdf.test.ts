import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Readable } from 'stream';

const getSettings = vi.fn();
const storageGet = vi.fn();
vi.mock('../database', () => ({ default: { getAdapter: () => ({ getSettings }) } }));
vi.mock('../../storage', () => ({ storage: () => ({ get: storageGet }) }));

const pdf = await import('../documentPdf');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

const DATA: import('../documentPdf').PdfDocumentData = {
  kind: 'invoice',
  number: 'INV-000042',
  dates: [{ label: 'Issued', value: '2026-01-01' }, { label: 'Due', value: '2026-01-31' }],
  party: { label: 'Bill to', name: 'Ada', lines: ['1 Main'] },
  lines: Array.from({ length: 60 }, (_v, i) => ({ description: `Line ${i}`, quantity: 1, unitPriceCents: 100, totalCents: 100 })),
  subtotalCents: 6000,
  taxLines: [{ label: 'Tax', cents: 480 }],
  totalCents: 6480,
  payments: [{ label: 'cash', cents: 1000 }],
  balanceDueCents: 5480,
  notes: 'Net 30',
};
const BRAND = { storeName: 'Bench Co', addressLines: ['9 Shop St'] };

const stream = (b: Buffer) => ({ body: Readable.from([b]), contentType: 'image/png' });

beforeEach(() => {
  vi.resetAllMocks();
});

describe('formatCents', () => {
  it.each([[0, '$0.00'], [5, '$0.05'], [123456, '$1,234.56'], [-250, '-$2.50']])('formats %i', (c, s) => {
    expect(pdf.formatCents(c)).toBe(s);
  });
});

describe('renderDocumentPdf', () => {
  it('renders a multi-page PDF without a logo, and the same inputs give the same bytes', async () => {
    const a = await pdf.renderDocumentPdf(DATA, BRAND);
    const b = await pdf.renderDocumentPdf(DATA, BRAND);
    expect(a.subarray(0, 4).toString()).toBe('%PDF');
    expect(a.equals(b)).toBe(true);
    expect((a.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThan(1);
  });

  it('embeds a PNG logo and renders a quote and a purchase order shape', async () => {
    const withLogo = await pdf.renderDocumentPdf({ ...DATA, kind: 'quote', payments: undefined, balanceDueCents: undefined, taxLines: [] }, { ...BRAND, logo: PNG });
    expect(withLogo.subarray(0, 4).toString()).toBe('%PDF');
    expect(withLogo.toString('latin1')).toContain('/Subtype /Image');
    const po = await pdf.renderDocumentPdf({ ...DATA, kind: 'purchase_order', dates: [], notes: null }, BRAND);
    expect(po.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('survives a logo pdfkit cannot decode', async () => {
    const broken = Buffer.concat([PNG.subarray(0, 8), Buffer.from('garbage')]);
    expect((await pdf.renderDocumentPdf(DATA, { ...BRAND, logo: broken })).subarray(0, 4).toString()).toBe('%PDF');
  });
});

describe('loadLogo', () => {
  it('reads an upload through the storage port and returns supported images only', async () => {
    storageGet.mockResolvedValue(stream(PNG));
    expect(await pdf.loadLogo('/uploads/logos/a.png')).toEqual(PNG);
    expect(storageGet).toHaveBeenCalledWith('logos', 'a.png');

    storageGet.mockResolvedValue(stream(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1])));
    expect(await pdf.loadLogo('/uploads/logos/a.jpg')).toBeDefined();

    storageGet.mockResolvedValue(stream(Buffer.from('<svg></svg>')));
    expect(await pdf.loadLogo('/uploads/logos/a.svg')).toBeUndefined();
  });

  it.each([
    undefined,
    null,
    '',
    'https://evil.example/uploads/logos/a.png',
    '/uploads/../../etc/passwd',
    '/uploads/logos/../../secret.png',
    '/uploads/logos/a/b.png',
    '/uploads/logos/a.png?x=1',
    '/other/logos/a.png',
  ])('never reads storage for %s', async (url) => {
    expect(await pdf.loadLogo(url)).toBeUndefined();
    expect(storageGet).not.toHaveBeenCalled();
  });

  it('skips a missing file, an oversized one and a store that throws', async () => {
    storageGet.mockResolvedValue(null);
    expect(await pdf.loadLogo('/uploads/logos/a.png')).toBeUndefined();
    storageGet.mockResolvedValue(stream(Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(3 * 1024 * 1024)])));
    expect(await pdf.loadLogo('/uploads/logos/a.png')).toBeUndefined();
    storageGet.mockRejectedValue(new Error('Invalid storage filename'));
    expect(await pdf.loadLogo('/uploads/logos/..%2F')).toBeUndefined();
  });
});

describe('loadBranding', () => {
  it('builds the store block from settings', async () => {
    getSettings.mockResolvedValue({ storeName: ' Bench Co ', storeAddress: '9 Shop St', storeCity: 'Town', storeState: 'CA', storeZip: '90000' });
    expect(await pdf.loadBranding()).toEqual({ storeName: 'Bench Co', addressLines: ['9 Shop St', 'Town, CA 90000'], logo: undefined });
  });

  it('tolerates no settings at all', async () => {
    getSettings.mockResolvedValue(null);
    expect(await pdf.loadBranding()).toEqual({ storeName: '', addressLines: [], logo: undefined });
  });
});

describe('builders', () => {
  it('strips unsafe characters from the download name', () => {
    expect(pdf.pdfFilename('INV-000042')).toBe('INV-000042.pdf');
    expect(pdf.pdfFilename('../a"b\r\n')).toBe('ab.pdf');
  });

  it('builds a quote with no customer, expiry or tax', () => {
    const data = pdf.quotePdfData(
      { id: 'abcdef12-x', subtotal: 10, total: 10, createdAt: 'not a date', items: [{ description: 'Fix', quantity: 1, unitPrice: 10, lineTotal: 10 }] },
      null
    );
    expect(data).toMatchObject({ number: 'Q-ABCDEF12', taxLines: [], party: { name: null, lines: [] }, dates: [{ label: 'Issued', value: '' }] });
  });
});

describe('invoicePdfData payment labels', () => {
  const payment = (over: Record<string, unknown>) => ({
    id: 'p', invoiceId: 'i', method: 'cash', amountCents: 100, reference: null, tenderTypeId: null, tenderName: null,
    orderId: null, registerId: null, drawerSessionId: null, recordedBy: null, createdAt: Date.parse('2026-01-02T12:00:00Z'), ...over,
  });
  const labels = (payments: unknown[]) =>
    pdf.invoicePdfData(
      { id: 'i', number: 1, displayNumber: 'INV-000001', customerId: null, customerName: null, quoteId: null, status: 'sent', issueDate: '2026-01-01',
        dueDate: '2026-01-31', subtotalCents: 0, taxCents: 0, totalCents: 0, paidCents: 0, balanceCents: 0, notes: null, createdAt: 1, lines: [], payments } as never,
      null
    ).payments?.map((p) => p.label);

  it('names a custom type and its reference, shows legacy zelle as Zelle, and keeps other methods as they are', () => {
    expect(labels([
      payment({ method: 'custom', tenderName: 'Venmo', reference: '@shop' }),
      payment({ method: 'custom', tenderName: null }),
      payment({ method: 'zelle', reference: 'Z-1' }),
      payment({ method: 'cash' }),
    ])).toEqual(['2026-01-02 Venmo (@shop)', '2026-01-02 Payment', '2026-01-02 Zelle (Z-1)', '2026-01-02 cash']);
  });
});
