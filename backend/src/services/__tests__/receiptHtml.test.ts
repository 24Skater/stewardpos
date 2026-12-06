import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderReceiptHtml, formatReceiptDate } from '../receiptHtml';
import { renderParts, TEMPLATE_KEYS } from '../templates';
import { renderReceiptText } from '../../api/routes/receipts';

// 03:30Z on 5 Dec is 22:30 on 4 Dec in New York (EST).
const SALE_MS = Date.UTC(2026, 11, 5, 3, 30);

const ORDER = {
  id: 'ord-12345678',
  createdAt: SALE_MS,
  items: [
    { quantity: 2, nameSnapshot: 'Oat Latte', size: 'Large', lineTotal: 9.5 },
    { quantity: 1, nameSnapshot: 'Banana Bread', lineTotal: 4 },
    { quantity: 1, kind: 'donation', nameSnapshot: 'Round up for the food bank', lineTotal: 1 },
  ],
  subtotal: 14.5,
  discountTotal: 1,
  taxTotal: 1.1,
  total: 14.6,
  paymentMethod: 'Gift card',
  payments: [{ method: 'custom', tenderName: 'Check', reference: 'No. 4412' }],
};

const SETTINGS = {
  storeName: 'Corner Cafe',
  storeEmail: 'hello@cornercafe.example',
  storePhone: '555-0100',
  storeAddress: '12 Main St',
  storeCity: 'Albany',
  storeState: 'NY',
  storeZip: '12207',
  timezone: 'America/New_York',
  brandColor: '#0f766e',
  receiptLogoUrl: 'https://cornercafe.example/logo.png',
  receiptHeaderText: 'Thanks for stopping by',
  receiptFooterText: 'See you tomorrow',
};

const OPTIONS = { includeItems: true, donationNote: 'Your gift is tax deductible' };

describe('renderReceiptHtml', () => {
  const html = renderReceiptHtml(ORDER, SETTINGS, OPTIONS);

  it('shows the store, items, totals and the store-zone time', () => {
    expect(html).toContain('Corner Cafe');
    expect(html).toContain('#ORD-1234');
    expect(html).toContain('Dec 4, 2026, 10:30 PM EST');
    expect(html).toContain('2 &times; Oat Latte (Large)');
    expect(html).toMatch(/text-align:right[^>]*>\$9\.50<\/td>/);
    for (const label of ['Subtotal', 'Discount', 'Round up for the food bank', 'Tax', 'Total']) expect(html).toContain(`>${label}<`);
    expect(html).toContain('Paid by Gift card');
    expect(html).toContain('Check: No. 4412');
    expect(html).toContain('Your gift is tax deductible');
    expect(html).toContain('Tel: 555-0100');
    expect(html).toContain('Albany, NY, 12207');
    expect(html).toContain('See you tomorrow');
  });

  it('is email-safe: no scripts, style blocks or external stylesheets', () => {
    expect(html).not.toMatch(/<script|<style|<link|@import/i);
    expect(html).toContain('max-width:480px');
    expect(html).toContain('src="https://cornercafe.example/logo.png"');
  });

  it('escapes item names and store fields', () => {
    const out = renderReceiptHtml(
      { ...ORDER, items: [{ quantity: 1, nameSnapshot: '<script>alert(1)</script>', lineTotal: 1 }] },
      { ...SETTINGS, storeName: 'A & B <b>' },
      OPTIONS
    );
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(out).toContain('A &amp; B &lt;b&gt;');
  });

  it('omits the logo when unset, relative or switched off', () => {
    expect(renderReceiptHtml(ORDER, { ...SETTINGS, receiptLogoUrl: '' }, OPTIONS)).not.toContain('<img');
    expect(renderReceiptHtml(ORDER, { ...SETTINGS, receiptLogoUrl: '/logo.png' }, OPTIONS)).not.toContain('<img');
    expect(renderReceiptHtml(ORDER, { ...SETTINGS, receiptShowLogo: false }, OPTIONS)).not.toContain('<img');
  });

  it('skips discount at zero and items when not included, and falls back to a neutral accent', () => {
    const out = renderReceiptHtml({ ...ORDER, discountTotal: 0 }, { ...SETTINGS, brandColor: 'red;x' }, { includeItems: false });
    expect(out).not.toContain('>Discount<');
    expect(out).not.toContain('Oat Latte');
    expect(out).not.toContain('red;x');
    expect(out).toContain('border-top:4px solid #111827');
  });

  it('uses dark text when the brand colour is too light for AA', () => {
    const out = renderReceiptHtml(ORDER, { ...SETTINGS, brandColor: '#ffee00' }, OPTIONS);
    expect(out).toContain('color:#111827;border-top:2px solid #ffee00');
  });

  it('has the expected structure', () => {
    const count = (tag: string) => (html.match(new RegExp(`<${tag}\\b`, 'g')) ?? []).length;
    expect(count('img')).toBe(1);
    expect(count('table')).toBe(3);
    // header, 2 item rows, subtotal, discount, donation, tax, total, payment lines, footer, 2 shell rows
    expect(count('tr')).toBeGreaterThanOrEqual(12);
  });

  // Regenerate docs/guides/receipt-email-sample.html with WRITE_RECEIPT_SAMPLE=1; normal runs leave the repo untouched.
  it.runIf(process.env.WRITE_RECEIPT_SAMPLE === '1')('writes the sample for the owner to open in a browser', () => {
    writeFileSync(resolve(__dirname, '../../../../docs/guides/receipt-email-sample.html'), html);
  });
});

describe('the text part and templates', () => {
  it('keeps the text part, in the store zone', () => {
    const text = renderReceiptText(ORDER, 'Receipt #ORD-1234', true, null, 'America/New_York');
    expect(text).toContain('Dec 4, 2026, 10:30 PM EST');
    expect(text).toContain('2 x Oat Latte (Large)');
  });

  it('formats an unset zone as UTC', () => {
    expect(formatReceiptDate(SALE_MS)).toContain('3:30 AM UTC');
  });

  it('inserts the designed HTML unescaped but escapes other variables', () => {
    const def = TEMPLATE_KEYS.receipt;
    const out = renderParts('email', def.subject, def.body, { receipt: 'x', orderId: '1', receiptHtml: '<b>ok</b>' }, def.htmlBody);
    expect(out.html).toBe('<b>ok</b>');
    expect(out.designed).toBe(true);
    const custom = renderParts('email', 's', 'Hi {{receipt}}', { receipt: '<i>' });
    expect(custom.html).toBe('Hi &lt;i&gt;');
    expect(custom.designed).toBe(false);
  });
});
