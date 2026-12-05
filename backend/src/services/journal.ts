import db from './database';
import { dateInZone } from './invoices';
import { ValidationError } from '../utils/errors';
import type { AccountMapping, JournalFact, JournalFactKind } from '../adapters/db/accounting';
import { CUSTOM_REF_PREFIX } from '../adapters/db/tenderTypes';

/**
 * The general journal (T-39): a day's takings as balanced debit and credit lines, one per source
 * (category revenue, each tender, tax by rate, tips, gift card liability, discounts, refunds, invoice
 * payments). Membership renewals are invoices, so their money arrives as invoice payments.
 *
 * Days are the org's own calendar days (settings.timezone), never the server's. Every amount is integer
 * cents. A source with no account mapping is still posted, flagged `unmapped`, never dropped.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_RANGE_DAYS = 366;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const TENDERS = ['cash', 'card', 'gift_card', 'store_credit', 'membership_credit', 'zelle', 'other'];

export type JournalSourceKind =
  | 'revenue' | 'discount' | 'tip' | 'gift_card_sold' | 'donation' | 'tax' | 'tax_included'
  | 'tender' | 'invoice_payment' | 'refund' | 'refund_adjustment';

export interface JournalLine {
  sourceKind: JournalSourceKind;
  /** Category, rate name or tender; null for the kind's single source. */
  sourceId: string | null;
  label: string;
  side: 'debit' | 'credit';
  cents: number;
  /** The mapped account, or null while the source is unmapped. */
  accountRef: string | null;
  /** The campaign the line's sales were tagged with; '' for none. Only present when asked for with `byCampaign`. */
  campaign?: string;
}

export interface UnmappedSource {
  sourceKind: JournalSourceKind;
  sourceId: string | null;
  label: string;
  cents: number;
}

export interface DailySummary {
  date: string;
  lines: JournalLine[];
  debitCents: number;
  creditCents: number;
  unmapped: UnmappedSource[];
}

/** Which source a fact lands on and which way it moves (+ debit, - credit). A refund reverses its sale's side. */
const ROUTES: Record<JournalFactKind, { kind: JournalSourceKind; sign: 1 | -1 }> = {
  revenue: { kind: 'revenue', sign: -1 },
  discount: { kind: 'discount', sign: 1 },
  tip: { kind: 'tip', sign: -1 },
  gift_card_sold: { kind: 'gift_card_sold', sign: -1 },
  donation: { kind: 'donation', sign: -1 },
  refund_donation: { kind: 'donation', sign: 1 },
  tax: { kind: 'tax', sign: -1 },
  tax_included: { kind: 'tax_included', sign: 1 },
  tender: { kind: 'tender', sign: 1 },
  invoice_payment: { kind: 'invoice_payment', sign: -1 },
  refund: { kind: 'refund', sign: 1 },
  refund_tax: { kind: 'tax', sign: 1 },
  refund_tip: { kind: 'tip', sign: 1 },
  refund_tender: { kind: 'tender', sign: -1 },
  refund_adjustment: { kind: 'refund_adjustment', sign: -1 },
};

const KIND_LABELS: Record<JournalSourceKind, string> = {
  revenue: 'Sales',
  discount: 'Discounts',
  tip: 'Tips payable',
  gift_card_sold: 'Gift card liability (sold)',
  donation: 'Donations',
  tax: 'Sales tax',
  tax_included: 'Tax included in prices',
  tender: 'Tender',
  invoice_payment: 'Invoice payments',
  refund: 'Refunds and returns',
  refund_adjustment: 'Refund adjustments (restocking fees, tax included in prices)',
};

export const JOURNAL_SOURCE_KINDS = Object.keys(KIND_LABELS) as JournalSourceKind[];

/** Custom tender type names by source id (`custom:<id>`), disabled types included: their sales are still in the books. */
type TenderNames = ReadonlyMap<string, string>;

function labelFor(kind: JournalSourceKind, id: string | null, tenderNames: TenderNames = new Map()): string {
  const base = KIND_LABELS[kind];
  if (kind === 'tender' && id?.startsWith(CUSTOM_REF_PREFIX)) return `${base}: ${tenderNames.get(id) ?? 'custom payment type'}`;
  if (kind === 'tender' && id === 'zelle') return `${base}: Zelle`;
  if (kind === 'tender' && id === 'gift_card') return 'Tender: gift card (liability redeemed)';
  if (kind === 'tender' && id === 'store_credit') return 'Tender: store credit (liability)';
  return id ? `${base}: ${id}` : base;
}

/** The mapping for a source: its own, else the kind's default, else none. A custom tender defaults to where `other` posts. */
function accountFor(mappings: readonly AccountMapping[], kind: string, id: string | null): string | null {
  const find = (sourceId: string | null) => mappings.find((m) => m.sourceKind === kind && m.sourceId === sourceId);
  const own = id === null ? undefined : find(id);
  const otherDefault = id?.startsWith(CUSTOM_REF_PREFIX) ? find('other') : undefined;
  return (own ?? otherDefault ?? find(null))?.accountRef ?? null;
}

function sourceIdOf(kind: JournalSourceKind, ref: string): string | null {
  if (kind === 'tender') return TENDERS.includes(ref) || ref.startsWith(CUSTOM_REF_PREFIX) ? ref : 'other';
  return ref === '' ? null : ref;
}

function summarize(
  date: string,
  facts: readonly JournalFact[],
  mappings: readonly AccountMapping[],
  tenderNames: TenderNames,
  byCampaign: boolean
): DailySummary {
  const net = new Map<string, { kind: JournalSourceKind; id: string | null; campaign: string; cents: number }>();
  for (const f of facts) {
    const { kind, sign } = ROUTES[f.kind];
    const id = sourceIdOf(kind, f.ref);
    // Every fact of one sale carries its campaign, so each campaign's lines balance on their own.
    const campaign = byCampaign ? (f.campaign ?? '') : '';
    const key = `${kind}\u0000${id ?? ''}\u0000${campaign}`;
    const row = net.get(key) ?? { kind, id, campaign, cents: 0 };
    net.set(key, { ...row, cents: row.cents + sign * f.cents });
  }

  const lines: JournalLine[] = [...net.values()]
    .filter((r) => r.cents !== 0)
    .map((r) => ({
      sourceKind: r.kind,
      sourceId: r.id,
      label: labelFor(r.kind, r.id, tenderNames),
      side: r.cents > 0 ? ('debit' as const) : ('credit' as const),
      cents: Math.abs(r.cents),
      accountRef: accountFor(mappings, r.kind, r.id),
      ...(byCampaign ? { campaign: r.campaign } : {}),
    }))
    .sort(
      (a, b) =>
        a.sourceKind.localeCompare(b.sourceKind) ||
        (a.sourceId ?? '').localeCompare(b.sourceId ?? '') ||
        (a.campaign ?? '').localeCompare(b.campaign ?? '')
    );

  const total = (side: JournalLine['side']) => lines.filter((l) => l.side === side).reduce((s, l) => s + l.cents, 0);
  const debitCents = total('debit');
  const creditCents = total('credit');
  if (debitCents !== creditCents) {
    throw new Error(`The journal for ${date} does not balance: debits ${debitCents} and credits ${creditCents} cents`);
  }
  const unmapped = lines
    .filter((l) => l.accountRef === null)
    .map(({ sourceKind, sourceId, label, cents }) => ({ sourceKind, sourceId, label, cents }));
  return { date, lines, debitCents, creditCents, unmapped };
}

function assertDate(value: string): number {
  const ms = DATE_ONLY.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
  // V8 rolls 2026-02-30 over to March 2; a round trip catches it.
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) throw new ValidationError('Dates must be real dates as YYYY-MM-DD');
  return ms;
}

/** Local days from `from` to `to` inclusive that had any activity, each balanced; `byCampaign` splits lines per campaign. */
export async function buildJournal(from: string, to: string, byCampaign = false): Promise<DailySummary[]> {
  const fromMs = assertDate(from);
  const toMs = assertDate(to);
  if (toMs < fromMs) throw new ValidationError('The end date cannot be before the start date');
  if ((toMs - fromMs) / DAY_MS + 1 > MAX_RANGE_DAYS) throw new ValidationError(`A journal covers at most ${MAX_RANGE_DAYS} days`);

  const adapter = db.getAdapter();
  const settings = (await adapter.getSettings()) as { timezone?: string } | null;
  // Zones sit within 14 hours of UTC, so a day of slack either side holds every local day in the range.
  const [facts, mappings, tenderTypes] = await Promise.all([
    adapter.getJournalFacts(fromMs - DAY_MS, toMs + 2 * DAY_MS),
    adapter.listAccountMappings(),
    adapter.listTenderTypes(),
  ]);
  const tenderNames = new Map(tenderTypes.map((t) => [`${CUSTOM_REF_PREFIX}${t.id}`, t.name]));

  const byDay = new Map<string, JournalFact[]>();
  for (const fact of facts) {
    const day = dateInZone(fact.ts, settings?.timezone);
    if (day < from || day > to) continue;
    byDay.set(day, [...(byDay.get(day) ?? []), fact]);
  }
  return [...byDay.keys()].sort().map((day) => summarize(day, byDay.get(day) as JournalFact[], mappings, tenderNames, byCampaign));
}

/** One local day; the timezone comes from the current org's settings, never from the caller. */
export async function buildDailySummary(date: string): Promise<DailySummary> {
  assertDate(date);
  const [day] = await buildJournal(date, date);
  return day ?? { date, lines: [], debitCents: 0, creditCents: 0, unmapped: [] };
}

/** Sources with no account across the days, merged so the screen lists each once. */
export function mergeUnmapped(days: readonly DailySummary[]): UnmappedSource[] {
  const merged = new Map<string, UnmappedSource>();
  for (const u of days.flatMap((d) => d.unmapped)) {
    const key = `${u.sourceKind}\u0000${u.sourceId ?? ''}`;
    const row = merged.get(key);
    merged.set(key, row ? { ...row, cents: row.cents + u.cents } : u);
  }
  return [...merged.values()];
}

/** Text a spreadsheet will not run as a formula. */
export function defuse(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** A cell a spreadsheet will not run as a formula, quoted when it needs to be. */
export function cell(value: string): string {
  const safe = defuse(value);
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export const money = (cents: number): string => (cents / 100).toFixed(2);

/** The general journal as CSV, one row per line, with a Campaign column when `withCampaign`. Other formats sit beside it in journalFormats.ts. */
export function journalToCsv(days: readonly DailySummary[], withCampaign = false): string {
  const rows = days.flatMap((day) =>
    day.lines.map((l) =>
      [day.date, l.accountRef ?? 'UNMAPPED', l.label, l.side === 'debit' ? money(l.cents) : '', l.side === 'credit' ? money(l.cents) : '',
        ...(withCampaign ? [l.campaign ?? ''] : [])]
        .map(cell)
        .join(',')
    )
  );
  return [`Date,Account,Description,Debit,Credit${withCampaign ? ',Campaign' : ''}`, ...rows].join('\r\n') + '\r\n';
}
