/**
 * GSM 03.38 helpers. A text stays one segment (160 septets) only if every
 * character is in the GSM alphabet; one emoji or curly quote switches the
 * whole message to UCS-2 and a segment drops to 70 characters.
 */

const BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const EXTENDED = '^{}\\[~]|€';

export const SINGLE_SEGMENT_LIMIT = 160;

const REPLACEMENTS: Record<string, string> = {
  '‘': "'", '’': "'", '‚': "'", '′': "'",
  '“': '"', '”': '"', '„': '"', '″': '"',
  '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '-', '―': '-', '−': '-',
  '…': '...',
};

const isGsm = (ch: string): boolean => BASIC.includes(ch) || EXTENDED.includes(ch);

function toGsmChar(ch: string): string {
  if (isGsm(ch)) return ch;
  if (REPLACEMENTS[ch] !== undefined) return REPLACEMENTS[ch];
  if (/\s/u.test(ch)) return ' ';
  // Accented letters GSM lacks fall back to the base letter; anything else (emoji, CJK) is dropped.
  const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
  return base !== ch && [...base].every(isGsm) ? base : '';
}

/** Rewrites text so every character is in the GSM-7 alphabet (basic or extended table). */
export function toGsm(text: string): string {
  return [...text.normalize('NFC')].map(toGsmChar).join('');
}

/** Length in GSM septets: extended-table characters take two. Assumes the text came through `toGsm`. */
export function gsmLength(text: string): number {
  return [...text].reduce((sum, ch) => sum + (EXTENDED.includes(ch) ? 2 : 1), 0);
}
