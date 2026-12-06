import type { ReportRange } from './reports.types';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * The `created_at` bounds handed to the index: the range widened by one day each side when per-location
 * zones apply (no two zones are a day apart), otherwise the range itself. The exact per-sale day test is
 * {@link zoneRangeSql}, ANDed after it.
 */
export function paddedBounds(range: ReportRange): [number, number] {
  return range.zones?.length ? [range.from - MS_PER_DAY, range.to + MS_PER_DAY] : [range.from, range.to];
}

/** The range's bounds for days counted in `timezone`: its own entry, else the store-zone bounds. */
export function boundsForZone(range: ReportRange, timezone: string): { from: number; to: number } {
  return range.zones?.find((z) => z.timezone === timezone) ?? range;
}

const num =(n: number): number => Math.trunc(Number(n));
const quote = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/**
 * ` AND (...)` keeping a sale only when it falls inside its own location's local days. Sales whose
 * register has no location, or whose location zone is not in `range.zones`, are held to the store-zone
 * bounds (`range.from`/`range.to`). Empty when every location uses the store zone, so single-zone orgs
 * run the query they always did.
 *
 * Bounds are integers and zone names have passed `isKnownZone`; both are inlined (quoted) so the
 * caller's positional parameters are untouched. `ts` writes an epoch-ms bound in the dialect's type.
 */
export function zoneRangeSql(
  range: ReportRange,
  createdCol: string,
  registerCol: string,
  ts: (ms: number) => string
): string {
  const zones = range.zones;
  if (!zones?.length) return '';
  const within = (from: number, to: number) => `${createdCol} >= ${ts(num(from))} AND ${createdCol} <= ${ts(num(to))}`;
  const inZone = (list: string) =>
    `${registerCol} IN (SELECT zr.id FROM registers zr JOIN locations zl ON zl.id = zr.location_id WHERE zl.timezone IN (${list}))`;
  const all = zones.map((z) => quote(z.timezone)).join(', ');
  const branches = zones.map((z) => `(${inZone(quote(z.timezone))} AND ${within(z.from, z.to)})`);
  branches.push(`((${registerCol} IS NULL OR NOT ${inZone(all)}) AND ${within(range.from, range.to)})`);
  return ` AND (${branches.join(' OR ')})`;
}

/** SQLite stores epoch ms; Postgres stores timestamps. */
export const sqliteTs = (ms: number): string => String(ms);
export const postgresTs = (ms: number): string => `to_timestamp(${ms} / 1000.0)`;
