import type { TaxClass, TaxRate } from '../adapters/db/types';

/**
 * Tax on integer cents. Discounts are applied by the caller before this runs, so
 * every `netCents` here is what the customer actually pays for the line (before
 * tax in exclusive mode, tax included in inclusive mode).
 *
 * Rules: half-up rounding on integer cents; an `exempt` class or a `nonTaxable` line
 * (tip, donation, gift card sale) yields 0; a product with no class is taxed at the
 * default rates when `defaultTaxable` is on. Default rates are the "Standard" class,
 * or, when a store never configured one, the legacy single `tax_rate_default`, so a
 * store that never touched tax setup prices exactly as it did before.
 */

export type TaxMode = 'exclusive' | 'inclusive';
export type TaxRounding = 'line' | 'order';

export interface TaxContext {
  mode: TaxMode;
  rounding: TaxRounding;
  defaultTaxable: boolean;
  classes: TaxClass[];
  rates: TaxRate[];
  /** settings.tax_rate_default in basis points; used when there is no Standard class. */
  legacyRateBps: number;
  /** A tax-exempt sale (certificate on file): every line yields 0. */
  exempt?: boolean;
}

export interface TaxLineInput {
  lineId: string;
  netCents: number;
  taxClassId?: string | null;
  nonTaxable?: boolean;
}

interface AppliedRate {
  /** Null for the legacy settings rate, which has no row. */
  rateId: string | null;
  name: string;
  rateBps: number;
}

export interface TaxLineResult {
  lineId: string;
  taxCents: number;
  rates: Array<{ rateId: string | null; cents: number }>;
}

export interface TaxByRate extends AppliedRate {
  taxableCents: number;
  taxCents: number;
}

export interface TaxResult {
  lines: TaxLineResult[];
  totalTaxCents: number;
  byRate: TaxByRate[];
}

/** a / b rounded half-up, for non-negative integers. */
function roundDiv(a: number, b: number): number {
  return Math.floor((2 * a + b) / (2 * b));
}

/**
 * Split `total` cents across `weights` proportionally, the remainder going to the
 * largest fractional shares, so the parts always sum to exactly `total`.
 */
export function allocateCents(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0 || total <= 0) return weights.map(() => 0);
  const shares = weights.map((w, i) => ({ i, base: Math.floor((total * w) / sum), rem: (total * w) % sum }));
  const out = shares.map((s) => s.base);
  let left = total - out.reduce((a, b) => a + b, 0);
  for (const s of [...shares].sort((a, b) => b.rem - a.rem || a.i - b.i)) {
    if (left-- <= 0) break;
    out[s.i] += 1;
  }
  return out;
}

function classRates(cls: TaxClass, ctx: TaxContext): AppliedRate[] {
  return ctx.rates
    .filter((r) => r.active && cls.rateIds.includes(r.id))
    .map((r) => ({ rateId: r.id, name: r.name, rateBps: r.rateBps }));
}

function defaultRates(ctx: TaxContext): AppliedRate[] {
  const standard = ctx.classes.find((c) => c.name === 'Standard' && c.kind === 'rates');
  if (standard) return classRates(standard, ctx);
  return ctx.legacyRateBps > 0 ? [{ rateId: null, name: 'Tax', rateBps: ctx.legacyRateBps }] : [];
}

function ratesFor(line: TaxLineInput, ctx: TaxContext, fallback: AppliedRate[]): AppliedRate[] {
  if (line.nonTaxable || ctx.exempt) return [];
  const cls = line.taxClassId ? ctx.classes.find((c) => c.id === line.taxClassId) : undefined;
  if (cls?.kind === 'exempt') return [];
  if (cls?.kind === 'rates') return classRates(cls, ctx);
  if (cls) return fallback; // kind 'taxable': the default rates
  return ctx.defaultTaxable ? fallback : [];
}

interface Group {
  rate: AppliedRate;
  den: number;
  members: Array<{ idx: number; net: number }>;
}

export function computeTax(lines: TaxLineInput[], ctx: TaxContext): TaxResult {
  const fallback = defaultRates(ctx);
  const groups = new Map<string, Group>();

  lines.forEach((line, idx) => {
    const rates = ratesFor(line, ctx, fallback);
    if (line.netCents <= 0 || rates.length === 0) return;
    // Inclusive: the price already holds tax at (sum of rates), so tax = net * rate / (1 + sum).
    const den = ctx.mode === 'inclusive' ? 10000 + rates.reduce((a, r) => a + r.rateBps, 0) : 10000;
    for (const rate of rates) {
      const key = `${rate.rateId ?? 'legacy'}|${den}`;
      const group = groups.get(key) ?? { rate, den, members: [] };
      group.members.push({ idx, net: line.netCents });
      groups.set(key, group);
    }
  });

  const results: TaxLineResult[] = lines.map((l) => ({ lineId: l.lineId, taxCents: 0, rates: [] }));
  const byRate = new Map<string, TaxByRate>();

  for (const { rate, den, members } of groups.values()) {
    const nets = members.map((m) => m.net);
    const sumNets = nets.reduce((a, b) => a + b, 0);
    const cents =
      ctx.rounding === 'line'
        ? nets.map((n) => roundDiv(n * rate.rateBps, den))
        : allocateCents(roundDiv(sumNets * rate.rateBps, den), nets);
    members.forEach((m, i) => {
      results[m.idx].taxCents += cents[i];
      results[m.idx].rates.push({ rateId: rate.rateId, cents: cents[i] });
    });

    const key = rate.rateId ?? 'legacy';
    const entry = byRate.get(key) ?? { ...rate, taxableCents: 0, taxCents: 0 };
    entry.taxableCents += nets.reduce((a, n) => a + roundDiv(n * 10000, den), 0);
    entry.taxCents += cents.reduce((a, b) => a + b, 0);
    byRate.set(key, entry);
  }

  return {
    lines: results,
    totalTaxCents: results.reduce((a, l) => a + l.taxCents, 0),
    byRate: [...byRate.values()],
  };
}
