import { describe, it, expect } from 'vitest';
import { journalToQbo, journalToIif, journalToXero } from '../journalFormats';
import type { DailySummary, JournalLine } from '../journal';

/** Golden output for each import format from a balanced fixture day, plus a day with awkward text. */
const line = (label: string, side: 'debit' | 'credit', cents: number, accountRef: string | null): JournalLine => ({
  sourceKind: side === 'debit' ? 'tender' : 'revenue', sourceId: null, label, side, cents, accountRef,
});

const day: DailySummary = {
  date: '2026-01-15',
  debitCents: 10_705,
  creditCents: 10_705,
  unmapped: [],
  lines: [
    line('Tender: cash', 'debit', 3725, '1000 Cash'),
    line('Tender: card', 'debit', 6980, '1010 Card clearing'),
    line('Sales: Apparel', 'credit', 9000, '4000 Apparel'),
    line('Sales tax: State', 'credit', 1705, null),
  ],
};

const awkward: DailySummary = {
  date: '2026-02-01',
  debitCents: 100,
  creditCents: 100,
  unmapped: [],
  lines: [line('Tender: cash', 'debit', 100, '1000'), line('Sales: Toys, Games\t', 'credit', 100, '=HYPERLINK("x")')],
};

/** The signed amounts of one entry add to zero cents. */
const sumCents = (amounts: string[]): number => amounts.reduce((s, a) => s + Math.round(parseFloat(a) * 100), 0);

describe('journal import formats', () => {
  it('QuickBooks Online CSV matches the golden file', () => {
    expect(journalToQbo([day])).toBe(
      [
        '*JournalNo,*JournalDate,*AccountName,*Debits,*Credits,Description',
        '20260115,01/15/2026,1000 Cash,37.25,,Tender: cash',
        '20260115,01/15/2026,1010 Card clearing,69.80,,Tender: card',
        '20260115,01/15/2026,4000 Apparel,,90.00,Sales: Apparel',
        '20260115,01/15/2026,UNMAPPED,,17.05,Sales tax: State',
        '',
      ].join('\r\n')
    );
  });

  it('QuickBooks Desktop IIF matches the golden file and sums to zero', () => {
    const iif = journalToIif([day, awkward]);
    expect(iif).toBe(
      [
        '!TRNS\tTRNSTYPE\tDATE\tACCNT\tAMOUNT\tMEMO',
        '!SPL\tTRNSTYPE\tDATE\tACCNT\tAMOUNT\tMEMO',
        '!ENDTRNS',
        'TRNS\tGENERAL JOURNAL\t01/15/2026\t1000 Cash\t37.25\tTender: cash',
        'SPL\tGENERAL JOURNAL\t01/15/2026\t1010 Card clearing\t69.80\tTender: card',
        'SPL\tGENERAL JOURNAL\t01/15/2026\t4000 Apparel\t-90.00\tSales: Apparel',
        'SPL\tGENERAL JOURNAL\t01/15/2026\tUNMAPPED\t-17.05\tSales tax: State',
        'ENDTRNS',
        'TRNS\tGENERAL JOURNAL\t02/01/2026\t1000\t1.00\tTender: cash',
        "SPL\tGENERAL JOURNAL\t02/01/2026\t'=HYPERLINK(\"x\")\t-1.00\tSales: Toys, Games ",
        'ENDTRNS',
        '',
      ].join('\r\n')
    );
    for (const entry of iif.split('ENDTRNS\r\n').slice(1, -1).concat([])) {
      expect(sumCents(entry.split('\r\n').filter(Boolean).map((r) => r.split('\t')[4]))).toBe(0);
    }
  });

  it('Xero manual journal CSV matches the golden file and sums to zero', () => {
    const csv = journalToXero([day]);
    expect(csv).toBe(
      [
        '*Narration,*Date,Description,*AccountCode,*Amount',
        'Daily takings 2026-01-15,15/01/2026,Tender: cash,1000 Cash,37.25',
        'Daily takings 2026-01-15,15/01/2026,Tender: card,1010 Card clearing,69.80',
        'Daily takings 2026-01-15,15/01/2026,Sales: Apparel,4000 Apparel,-90.00',
        'Daily takings 2026-01-15,15/01/2026,Sales tax: State,UNMAPPED,-17.05',
        '',
      ].join('\r\n')
    );
    expect(sumCents(csv.trim().split('\r\n').slice(1).map((r) => r.split(',')[4]))).toBe(0);
  });

  it('defuses formulas and quotes commas in the CSV formats', () => {
    expect(journalToQbo([awkward])).toContain('"\'=HYPERLINK(""x"")"');
    expect(journalToXero([awkward])).toContain('"Sales: Toys, Games\t"');
  });

  it('writes only the header for no days', () => {
    expect(journalToQbo([])).toBe('*JournalNo,*JournalDate,*AccountName,*Debits,*Credits,Description\r\n');
  });
});
