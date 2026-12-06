import { renderTemplate } from './templates';
import { formatReceiptDateShort } from './receiptHtml';
import { withStopNotice } from './sms';
import { SINGLE_SEGMENT_LIMIT, gsmLength, toGsm } from '../sms/gsm';

export const DONATION_EMAIL_ONLY_LIMIT = 250;
export const DONATION_EMAIL_ONLY_MESSAGE =
  'Send this receipt by email: donations of $250 or more need a full acknowledgment';

const STORE_NAME_CAP = 30;
const THANKS = / ?Thank you!/;

type Line = Record<string, unknown>;

/** True when the sale has a donation line of $250.00 or more. */
export function hasLargeDonation(order: Record<string, unknown>): boolean {
  return ((order.items as Line[]) ?? []).some(
    (item) => item.kind === 'donation' && Number(item.lineTotal ?? 0) >= DONATION_EMAIL_ONLY_LIMIT
  );
}

function itemCountLabel(order: Record<string, unknown>): string {
  const count = ((order.items as Line[]) ?? [])
    .filter((item) => item.kind !== 'donation')
    .reduce((sum, item) => sum + Number(item.quantity ?? 0), 0);
  return `${count} ${count === 1 ? 'item' : 'items'}`;
}

/**
 * The text-message receipt: a fixed set of fields, as GSM-7, and short enough that the text plus
 * " Reply STOP to opt out." is one 160-character segment. Too long: the store name shrinks first,
 * then "Thank you!" goes, then the text is cut.
 */
export async function buildReceiptSms(
  order: Record<string, unknown>,
  settings: Record<string, unknown> | null,
  timeZone?: string
): Promise<string> {
  const storeName = toGsm(String(settings?.storeName || 'Receipt')).trim().slice(0, STORE_NAME_CAP).trim() || 'Receipt';
  const vars = {
    receiptNumber: String(order.id).slice(0, 8).toUpperCase(),
    dateTime: formatReceiptDateShort(Number(order.createdAt), timeZone),
    itemCount: itemCountLabel(order),
    total: `$${Number(order.total ?? 0).toFixed(2)}`,
    payment: String(order.paymentMethod ?? 'other'),
  };
  const render = async (name: string) => toGsm((await renderTemplate('receipt', 'sms', { ...vars, storeName: name })).text);
  const fits = (text: string) => gsmLength(withStopNotice(text)) <= SINGLE_SEGMENT_LIMIT;

  let text = await render(storeName);
  for (let len = storeName.length - 1; !fits(text) && len >= 1; len--) {
    text = await render(storeName.slice(0, len).trim());
  }
  if (!fits(text)) text = text.replace(THANKS, '');
  // Last resort (a very long payment name, say): cut the text itself.
  while (!fits(text) && text.length > 0) text = text.slice(0, -1);
  return text.trim();
}
