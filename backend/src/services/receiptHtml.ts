/**
 * The emailed receipt as email-safe HTML: a table layout with inline styles only (no external CSS,
 * no scripts), because Gmail strips <style> in places and Outlook renders with Word. The wording
 * rules match the printed receipt (src/components/ReceiptDialog.tsx) and renderReceiptText:
 * Tel: line, header text under the store, footer text last, discount only when greater than 0, a
 * donation on its own line above tax, custom tender references, and the donation note.
 */

type Row = Record<string, unknown>;

export interface ReceiptHtmlOptions {
  includeItems: boolean;
  donationNote?: string | null;
  /**
   * A shop's customised template, already rendered and escaped. When given it replaces the items and
   * totals block so the shop's own wording still arrives, inside the same header and footer.
   */
  customBodyHtml?: string;
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const INK = '#111827';
const MUTED = '#4b5563';
const RULE = '#e5e7eb';
const MIN_TEXT_CONTRAST = 4.5; // WCAG AA, normal text

const money = (value: unknown): string => `$${Number(value ?? 0).toFixed(2)}`;

/** Date and time in the store's zone with its abbreviation ("Dec 4, 2026, 10:30 PM EST"); an unset or unknown zone is UTC. */
export function formatReceiptDate(ms: number, timeZone?: string): string {
  return formatInZone(ms, timeZone, { year: 'numeric', timeZoneName: 'short' });
}

/** The short form for a text message ("Dec 4 10:30 PM"), in the same zone with the same fallback. */
export function formatReceiptDateShort(ms: number, timeZone?: string): string {
  return formatInZone(ms, timeZone, {}).replace(',', '');
}

function formatInZone(ms: number, timeZone: string | undefined, extra: Intl.DateTimeFormatOptions): string {
  const format = (zone: string) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone: zone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...extra,
    }).format(new Date(ms));
  try {
    return format(timeZone || 'UTC');
  } catch {
    return format('UTC');
  }
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

/** Contrast of a hex colour against white. */
const contrastOnWhite = (hex: string): number => 1.05 / (luminance(hex) + 0.05);

/** Only a six-digit hex is trusted into a style attribute; anything else is the neutral dark. */
function accentOf(brandColor: unknown): { accent: string; accentText: string } {
  const accent = typeof brandColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(brandColor) ? brandColor : INK;
  return { accent, accentText: contrastOnWhite(accent) >= MIN_TEXT_CONTRAST ? accent : INK };
}

/** An absolute http(s) URL or nothing: a relative path means nothing in a customer's inbox. */
function absoluteUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

const cell = (style: string, content: string, extra = ''): string => `<td ${extra} style="font-family:${FONT};${style}">${content}</td>`;

const line = (label: string, amount: string, style = ''): string =>
  `<tr>${cell(`padding:3px 0;font-size:14px;color:${MUTED};${style}`, label)}${cell(`padding:3px 0;font-size:14px;color:${INK};text-align:right;${style}`, amount, 'align="right"')}</tr>`;

function itemRow(item: Row): string {
  const variant = [item.size, item.color].filter(Boolean).join(' ');
  const name = `${item.nameSnapshot ?? 'Item'}${variant ? ` (${variant})` : ''}`;
  return `<tr>${cell(`padding:6px 0;font-size:14px;color:${INK};border-bottom:1px solid ${RULE};`, `${escapeHtml(item.quantity)} &times; ${escapeHtml(name)}`)}${cell(`padding:6px 0 6px 12px;font-size:14px;color:${INK};text-align:right;white-space:nowrap;border-bottom:1px solid ${RULE};`, escapeHtml(money(item.lineTotal)), 'align="right"')}</tr>`;
}

function headerBlock(settings: Row, order: Row, timeZone: string | undefined, accentText: string): string {
  const logo = settings.receiptShowLogo === false ? null : absoluteUrl(settings.receiptLogoUrl);
  const storeName = String(settings.storeName || 'Receipt');
  const ref = String(order.id ?? '').slice(0, 8).toUpperCase();
  const when = formatReceiptDate(Number(order.createdAt), timeZone);
  const headerText = settings.receiptHeaderText
    ? `<div style="font-size:13px;font-style:italic;color:${MUTED};padding-top:8px;">${escapeHtml(settings.receiptHeaderText)}</div>`
    : '';
  return `<tr><td align="center" style="font-family:${FONT};padding:28px 24px 16px;">
${logo ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(storeName)}" style="display:block;margin:0 auto 12px;max-height:60px;max-width:200px;height:auto;border:0;">` : ''}<div style="font-size:22px;line-height:28px;font-weight:700;color:${INK};">${escapeHtml(storeName)}</div>
<div style="font-size:13px;color:${MUTED};padding-top:6px;">Receipt <strong style="color:${accentText};">#${escapeHtml(ref)}</strong></div>
<div style="font-size:13px;color:${MUTED};">${escapeHtml(when)}</div>${headerText}</td></tr>`;
}

function totalsBlock(order: Row, donation: Row | undefined, accent: string, accentText: string): string {
  const rows = [line('Subtotal', escapeHtml(money(Number(order.subtotal ?? 0) - Number(donation?.lineTotal ?? 0))))];
  // Only when there was one, as in the text version.
  if (Number(order.discountTotal ?? 0) > 0) rows.push(line('Discount', escapeHtml(`-${money(order.discountTotal)}`)));
  if (donation) rows.push(line(escapeHtml(donation.nameSnapshot), escapeHtml(money(donation.lineTotal))));
  rows.push(line('Tax', escapeHtml(money(order.taxTotal))));
  rows.push(
    `<tr>${cell(`padding:10px 0 0;font-size:20px;font-weight:700;color:${accentText};border-top:2px solid ${accent};`, 'Total')}${cell(`padding:10px 0 0;font-size:20px;font-weight:700;color:${accentText};text-align:right;border-top:2px solid ${accent};`, escapeHtml(money(order.total)), 'align="right"')}</tr>`
  );
  return rows.join('');
}

function paymentBlock(order: Row): string {
  const out: string[] = [];
  if (order.paymentMethod) out.push(`Paid by ${escapeHtml(order.paymentMethod)}`);
  for (const payment of (order.payments as Row[] | undefined) ?? []) {
    if (payment.method === 'custom' && payment.reference) out.push(`${escapeHtml(payment.tenderName ?? 'Payment')}: ${escapeHtml(payment.reference)}`);
  }
  if (out.length === 0) return '';
  return `<tr><td colspan="2" style="font-family:${FONT};padding-top:12px;font-size:14px;color:${INK};">${out.join('<br>')}</td></tr>`;
}

function cardBlock(order: Row): string {
  const card = order.cardReceipt as Row | null | undefined;
  if (!card) return '';
  const emv: Array<[string, unknown]> = [
    ['App', card.applicationPreferredName], ['AID', card.dedicatedFileName], ['Account', card.accountType],
    ['Auth', card.authorizationCode], ['ARC', card.authorizationResponseCode], ['AC', card.applicationCryptogram],
    ['TVR', card.terminalVerificationResults], ['TSI', card.transactionStatusInformation], ['CVM', card.cardholderVerificationMethod],
  ];
  const present = emv.filter(([, v]) => v !== null && v !== undefined && v !== '');
  if (present.length === 0) return '';
  return `<tr><td colspan="2" style="font-family:${FONT};padding-top:12px;font-size:12px;color:${MUTED};">${present.map(([k, v]) => `${k}: ${escapeHtml(v)}`).join('<br>')}</td></tr>`;
}

function footerBlock(settings: Row, donationNote: string | null | undefined, hasDonation: boolean): string {
  const cityStateZip = [settings.storeCity, settings.storeState, settings.storeZip]
    .filter(Boolean)
    .join(settings.storeCity && settings.storeState ? ', ' : ' ');
  const lines = [
    settings.receiptFooterText ? String(settings.receiptFooterText) : '',
    donationNote && hasDonation ? donationNote : '',
    settings.storeAddress ? String(settings.storeAddress) : '',
    cityStateZip,
    settings.storePhone ? `Tel: ${settings.storePhone}` : '',
    settings.storeEmail ? String(settings.storeEmail) : '',
  ].filter(Boolean);
  if (lines.length === 0) return '';
  return `<tr><td align="center" style="font-family:${FONT};padding:16px 24px 24px;font-size:12px;line-height:18px;color:${MUTED};border-top:1px solid ${RULE};">${lines.map((l) => escapeHtml(l).replace(/\n/g, '<br>')).join('<br>')}</td></tr>`;
}

export function renderReceiptHtml(
  order: Record<string, unknown>,
  settings: Record<string, unknown> | null | undefined,
  options: ReceiptHtmlOptions
): string {
  const s = settings ?? {};
  const { accent, accentText } = accentOf(s.brandColor);
  const allItems = (order.items as Row[]) ?? [];
  const donation = allItems.find((item) => item.kind === 'donation');
  const items = options.includeItems ? allItems.filter((item) => item.kind !== 'donation').map(itemRow).join('') : '';
  const timeZone = typeof s.timezone === 'string' ? s.timezone : undefined;

  const body = options.customBodyHtml
    ? `<tr><td style="font-family:${FONT};padding:0 24px 20px;font-size:14px;line-height:21px;color:${INK};">${options.customBodyHtml}</td></tr>`
    : `<tr><td style="padding:0 24px 20px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${items}${totalsBlock(order, donation, accent, accentText)}${paymentBlock(order)}${cardBlock(order)}</table></td></tr>`;

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(s.storeName || 'Receipt')}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f4f6;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;background:#ffffff;border-top:4px solid ${accent};border-radius:4px;">
${headerBlock(s, order, timeZone, accentText)}${body}${footerBlock(s, options.donationNote, Boolean(donation))}
</table></td></tr></table></body></html>`;
}
