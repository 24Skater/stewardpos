import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { connect, tag, type Harness } from './harness';
import { ValidationError } from '../../../../utils/errors';

/**
 * Tax setup SQL against a real Postgres: the CTE-free CRUD, the class-to-rate
 * link replacement, and the mapping of bad ids to 400/404 instead of a 500.
 * Names carry a unique mark so the migration's "Default"/"Standard" rows are
 * never touched.
 */
let h: Harness;
const mark = tag();
const UNKNOWN = '00000000-0000-0000-0000-0000000000ff';
const MALFORMED = 'not-a-uuid';

async function wipe(): Promise<void> {
  // Jurisdictions cascade to rates and links; classes cascade to links.
  await h.query('DELETE FROM tax_classes WHERE name LIKE $1', [`${mark}%`]);
  await h.query('DELETE FROM tax_jurisdictions WHERE name LIKE $1', [`${mark}%`]);
}

beforeAll(async () => {
  h = await connect();
}, 30_000);

beforeEach(wipe);

afterAll(async () => {
  await wipe();
  await h.close();
});

describe('tax jurisdictions', () => {
  it('creates, lists, renames and deletes', async () => {
    const j = await h.adapter.createTaxJurisdiction(`${mark}State`);
    expect(j.name).toBe(`${mark}State`);
    expect((await h.adapter.listTaxJurisdictions()).map((x) => x.id)).toContain(j.id);
    expect(await h.adapter.updateTaxJurisdiction(j.id, `${mark}Texas`)).toEqual({ id: j.id, name: `${mark}Texas` });
    expect(await h.adapter.deleteTaxJurisdiction(j.id)).toBe(true);
    expect(await h.adapter.deleteTaxJurisdiction(j.id)).toBe(false);
  });

  it('treats unknown and malformed ids as not found', async () => {
    expect(await h.adapter.updateTaxJurisdiction(UNKNOWN, 'x')).toBeNull();
    expect(await h.adapter.updateTaxJurisdiction(MALFORMED, 'x')).toBeNull();
    expect(await h.adapter.deleteTaxJurisdiction(UNKNOWN)).toBe(false);
    expect(await h.adapter.deleteTaxJurisdiction(MALFORMED)).toBe(false);
  });
});

describe('tax rates', () => {
  it('creates, lists, updates and deletes, returning rate_bps as a number', async () => {
    const j = await h.adapter.createTaxJurisdiction(`${mark}County`);
    const r = await h.adapter.createTaxRate({ jurisdictionId: j.id, name: `${mark}Local`, rateBps: 150, active: true });
    expect(r).toMatchObject({ jurisdictionId: j.id, rateBps: 150, active: true });
    expect((await h.adapter.listTaxRates()).some((x) => x.id === r.id)).toBe(true);
    expect(await h.adapter.updateTaxRate(r.id, { active: false, rateBps: 200 })).toMatchObject({
      active: false,
      rateBps: 200,
      name: `${mark}Local`,
    });
    expect(await h.adapter.deleteTaxRate(r.id)).toBe(true);
    expect(await h.adapter.deleteTaxRate(r.id)).toBe(false);
  });

  it('maps unknown and malformed ids', async () => {
    expect(await h.adapter.updateTaxRate(UNKNOWN, { name: 'x' })).toBeNull();
    expect(await h.adapter.deleteTaxRate(UNKNOWN)).toBe(false);
    expect(await h.adapter.deleteTaxRate(MALFORMED)).toBe(false);
    await expect(h.adapter.updateTaxRate(MALFORMED, { name: 'x' })).rejects.toBeInstanceOf(ValidationError);
  });

  it('refuses an unknown or malformed jurisdiction with a ValidationError', async () => {
    const input = { name: `${mark}Bad`, rateBps: 1, active: true };
    await expect(h.adapter.createTaxRate({ ...input, jurisdictionId: UNKNOWN })).rejects.toBeInstanceOf(ValidationError);
    await expect(h.adapter.createTaxRate({ ...input, jurisdictionId: MALFORMED })).rejects.toBeInstanceOf(ValidationError);
    const j = await h.adapter.createTaxJurisdiction(`${mark}Ok`);
    const r = await h.adapter.createTaxRate({ ...input, jurisdictionId: j.id });
    await expect(h.adapter.updateTaxRate(r.id, { jurisdictionId: UNKNOWN })).rejects.toBeInstanceOf(ValidationError);
  });

  it('removes a deleted jurisdiction rates with it', async () => {
    const j = await h.adapter.createTaxJurisdiction(`${mark}Gone`);
    const r = await h.adapter.createTaxRate({ jurisdictionId: j.id, name: `${mark}R`, rateBps: 5, active: true });
    await h.adapter.deleteTaxJurisdiction(j.id);
    expect((await h.adapter.listTaxRates()).some((x) => x.id === r.id)).toBe(false);
  });
});

describe('tax classes', () => {
  async function twoRates(): Promise<[string, string]> {
    const j = await h.adapter.createTaxJurisdiction(`${mark}City`);
    const a = await h.adapter.createTaxRate({ jurisdictionId: j.id, name: `${mark}A`, rateBps: 100, active: true });
    const b = await h.adapter.createTaxRate({ jurisdictionId: j.id, name: `${mark}B`, rateBps: 200, active: true });
    return [a.id, b.id];
  }

  it('sets, replaces and keeps rateIds', async () => {
    const [a, b] = await twoRates();
    const c = await h.adapter.createTaxClass({ name: `${mark}Food`, kind: 'rates', rateIds: [a, a] });
    expect(c).toMatchObject({ name: `${mark}Food`, kind: 'rates', rateIds: [a] });
    expect((await h.adapter.updateTaxClass(c.id, { rateIds: [b] }))?.rateIds).toEqual([b]);
    expect(await h.adapter.updateTaxClass(c.id, { name: `${mark}Groceries` })).toMatchObject({
      name: `${mark}Groceries`,
      rateIds: [b],
    });
    expect((await h.adapter.updateTaxClass(c.id, { rateIds: [] }))?.rateIds).toEqual([]);
    expect((await h.adapter.listTaxClasses()).find((x) => x.id === c.id)).toMatchObject({ kind: 'rates', rateIds: [] });
  });

  it('creates an exempt class with no rates and deletes it', async () => {
    const c = await h.adapter.createTaxClass({ name: `${mark}Exempt`, kind: 'exempt', rateIds: [] });
    expect(c.rateIds).toEqual([]);
    expect(await h.adapter.deleteTaxClass(c.id)).toBe(true);
    expect(await h.adapter.deleteTaxClass(c.id)).toBe(false);
  });

  it('treats unknown and malformed class ids as not found', async () => {
    expect(await h.adapter.updateTaxClass(UNKNOWN, { name: 'x' })).toBeNull();
    expect(await h.adapter.deleteTaxClass(UNKNOWN)).toBe(false);
    expect(await h.adapter.deleteTaxClass(MALFORMED)).toBe(false);
    await expect(h.adapter.updateTaxClass(MALFORMED, { name: 'x' })).rejects.toBeInstanceOf(ValidationError);
  });

  it('refuses unknown or malformed rate ids and rolls back the class', async () => {
    await expect(
      h.adapter.createTaxClass({ name: `${mark}Bad`, kind: 'rates', rateIds: [UNKNOWN] })
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      h.adapter.createTaxClass({ name: `${mark}Bad`, kind: 'rates', rateIds: [MALFORMED] })
    ).rejects.toBeInstanceOf(ValidationError);
    expect((await h.adapter.listTaxClasses()).some((x) => x.name === `${mark}Bad`)).toBe(false);

    const c = await h.adapter.createTaxClass({ name: `${mark}Ok`, kind: 'taxable', rateIds: [] });
    await expect(h.adapter.updateTaxClass(c.id, { rateIds: [UNKNOWN] })).rejects.toBeInstanceOf(ValidationError);
  });
});
