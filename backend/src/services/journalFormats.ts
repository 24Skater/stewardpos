import { cell, defuse, money } from './journal';
import type { DailySummary } from './journal';

/**
 * Journal files that import straight into accounting tools (T-67), built from the same balanced daily
 * summaries as the generic CSV. Amounts stay integer cents until `money` formats them; each day is one
 * journal entry whose debits equal its credits, so every file balances per day.
 */

export type JournalFormat = 'qbo' | 'iif' | 'xero';

export interface JournalFormatSpec {
  extension: string;
  contentType: string;
  serialize: (days: readonly DailySummary[]) => string;
}

const usDate = (iso: string): string => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
const ukDate = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const account = (ref: string | null): string => ref ?? 'UNMAPPED';
const signed = (side: 'debit' | 'credit', cents: number): string => money(side === 'debit' ? cents : -cents);
/** A tab-separated field: formula-defused and never able to break the row. */
const tabCell = (value: string): string => defuse(value).replace(/[\t\r\n]+/g, ' ');

/** QuickBooks Online journal entry import: one entry per day, numbered by date, dates as MM/DD/YYYY. */
export function journalToQbo(days: readonly DailySummary[]): string {
  const rows = days.flatMap((day) =>
    day.lines.map((l) =>
      [
        day.date.replace(/-/g, ''), usDate(day.date), account(l.accountRef),
        l.side === 'debit' ? money(l.cents) : '', l.side === 'credit' ? money(l.cents) : '', l.label,
      ].map(cell).join(',')
    )
  );
  return ['*JournalNo,*JournalDate,*AccountName,*Debits,*Credits,Description', ...rows].join('\r\n') + '\r\n';
}

/** QuickBooks Desktop IIF: a general journal transaction per day, debits positive and credits negative, summing to zero. */
export function journalToIif(days: readonly DailySummary[]): string {
  const header = ['!TRNS\tTRNSTYPE\tDATE\tACCNT\tAMOUNT\tMEMO', '!SPL\tTRNSTYPE\tDATE\tACCNT\tAMOUNT\tMEMO', '!ENDTRNS'];
  const rows = days.flatMap((day) => [
    ...day.lines.map((l, i) =>
      [i === 0 ? 'TRNS' : 'SPL', 'GENERAL JOURNAL', usDate(day.date), tabCell(account(l.accountRef)), signed(l.side, l.cents), tabCell(l.label)].join('\t')
    ),
    'ENDTRNS',
  ]);
  return [...header, ...rows].join('\r\n') + '\r\n';
}

/** Xero manual journal import: one narration per day, debits positive and credits negative, dates as DD/MM/YYYY. */
export function journalToXero(days: readonly DailySummary[]): string {
  const rows = days.flatMap((day) =>
    day.lines.map((l) =>
      // The amount is a number we built, so it skips cell(), which would defuse its minus sign.
      [...[`Daily takings ${day.date}`, ukDate(day.date), l.label, account(l.accountRef)].map(cell), signed(l.side, l.cents)].join(',')
    )
  );
  return ['*Narration,*Date,Description,*AccountCode,*Amount', ...rows].join('\r\n') + '\r\n';
}

export const JOURNAL_FORMATS: Record<JournalFormat, JournalFormatSpec> = {
  qbo: { extension: 'csv', contentType: 'text/csv; charset=utf-8', serialize: journalToQbo },
  iif: { extension: 'iif', contentType: 'text/plain; charset=utf-8', serialize: journalToIif },
  xero: { extension: 'csv', contentType: 'text/csv; charset=utf-8', serialize: journalToXero },
};
