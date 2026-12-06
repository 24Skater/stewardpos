import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, tag, type Harness } from './harness';

/**
 * T-78 against a real Postgres: a sale counts on the calendar day of its register's location zone, a
 * location with no zone follows the store zone, and the org-wide figures are the sum of the locations.
 *
 * Own organisation, so no other file's orders fold into these counts. The store is in Los Angeles;
 * "New York" and "Los Angeles" set their zones, "Inherits" has none. Migration 078 itself (UTC to NULL)
 * is a one-off over existing rows, so its effect is asserted by creating a location with no zone and
 * reading the hourly and daily reports the way a migrated single-location org is read.
 */
let h: Harness;
const mark = tag();

let orgId: string;
const locationIds: string[] = [];
const registerIds: string[] = [];
const orderIds: string[] = [];
let counter = 0;

const LA_DAY = { from: Date.parse('2001-03-10T08:00:00.000Z'), to: Date.parse('2001-03-11T07:59:59.999Z') };
const NY_DAY = { from: Date.parse('2001-03-10T05:00:00.000Z'), to: Date.parse('2001-03-11T04:59:59.999Z') };
const RANGE = { ...LA_DAY, zones: [{ timezone: 'America/New_York', ...NY_DAY }] };

async function makeSite(name: string, timezone?: string): Promise<{ location: string; register: string }> {
  counter += 1;
  const slug = `${mark}-${name}`.toLowerCase();
  const location = await h.adapter.createLocation({ org_id: orgId, name: `${mark} ${name}`, slug, timezone });
  if (typeof location === 'string') throw new Error(`expected a location row, got ${location}`);
  const register = await h.adapter.createRegister({
    org_id: orgId, location_id: String(location.id), name: `${mark} ${name}`, register_number: counter,
    display_code: `${mark}-${counter}`, type: 'fixed', has_cash_drawer: true, status: 'active',
  });
  if (typeof register === 'string') throw new Error(`expected a register row, got ${register}`);
  locationIds.push(String(location.id));
  registerIds.push(String(register.id));
  return { location: String(location.id), register: String(register.id) };
}

async function sale(registerId: string, at: string, amount = 10): Promise<void> {
  const order = await h.adapter.createOrder({
    items: [], subtotal: amount, discountTotal: 0, taxTotal: 0, total: amount, paymentMethod: 'Cash', registerId,
  });
  await h.query('UPDATE orders SET created_at = $2 WHERE id = $1', [String(order.id), at]);
  orderIds.push(String(order.id));
}

let ny: { location: string; register: string };
let la: { location: string; register: string };
let inherits: { location: string; register: string };

beforeAll(async () => {
  h = await connect();
  orgId = String(
    (await h.query('INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id', [`${mark} org`, `${mark}-org`])).rows[0].id
  );
  h.actAs(orgId);
  await h.adapter.updateSettings({ timezone: 'America/Los_Angeles' });

  ny = await makeSite('New York', 'America/New_York');
  la = await makeSite('Los Angeles', 'America/Los_Angeles');
  inherits = await makeSite('Inherits');

  await sale(ny.register, '2001-03-11T04:30:00.000Z'); // 23:30 on 10 March in New York
  await sale(la.register, '2001-03-11T07:30:00.000Z'); // 23:30 on 10 March in Los Angeles
  await sale(ny.register, '2001-03-11T05:30:00.000Z'); // 00:30 on 11 March in New York
  await sale(inherits.register, '2001-03-10T06:30:00.000Z'); // 22:30 on 9 March in Los Angeles
}, 30_000);

afterAll(async () => {
  await h.query('DELETE FROM orders WHERE id = ANY($1)', [orderIds]);
  await h.query('DELETE FROM registers WHERE id = ANY($1)', [registerIds]);
  await h.query('DELETE FROM locations WHERE id = ANY($1)', [locationIds]);
  await h.query('DELETE FROM settings WHERE org_id = $1', [orgId]);
  await h.query('DELETE FROM organizations WHERE id = $1', [orgId]);
  await h.close();
});

describe('per-location days on Postgres', () => {
  it('stores no zone for a location created without one', async () => {
    const row = (await h.adapter.getLocationById(inherits.location)) as Record<string, unknown>;
    expect(row.timezone).toBeNull();
    expect(await h.adapter.listLocationTimezones()).toEqual(expect.arrayContaining(['America/New_York', 'America/Los_Angeles']));
  });

  it('counts each 23:30 sale on its own local day, and the org-wide total is the sum of the locations', async () => {
    const all = await h.adapter.getSalesTotals(RANGE);
    const byNy = await h.adapter.getSalesTotals(RANGE, { locationIds: [ny.location] });
    const byLa = await h.adapter.getSalesTotals(RANGE, { locationIds: [la.location] });

    expect([byNy.orderCount, byLa.orderCount, all.orderCount]).toEqual([1, 1, 2]);
    expect(all.net).toBe(byNy.net + byLa.net);
    expect(await h.adapter.getSalesByDay(RANGE)).toEqual([{ date: '2001-03-10', orderCount: 2, gross: 20, net: 20 }]);
  });

  it('keeps a location with no zone on the store zone, in the daily and hourly reports alike', async () => {
    const day9 = { from: Date.parse('2001-03-09T08:00:00.000Z'), to: Date.parse('2001-03-10T07:59:59.999Z') };

    expect((await h.adapter.getSalesByDay(day9)).map((d) => d.date)).toEqual(['2001-03-09']);
    expect(await h.adapter.getRegisterHourly(day9, inherits.register)).toEqual([{ hour: 22, orderCount: 1, net: 10 }]);
  });

  it('reads a located register hourly report in its own zone on its own days', async () => {
    expect(await h.adapter.getRegisterHourly(RANGE, ny.register)).toEqual([{ hour: 23, orderCount: 1, net: 10 }]);
  });

  it('clears a location zone with null and reports whether a location has sales', async () => {
    await h.adapter.updateLocation(ny.location, { timezone: null });
    const row = (await h.adapter.getLocationById(ny.location)) as Record<string, unknown>;
    expect(row.timezone).toBeNull();

    const list = (await h.adapter.getLocations(orgId)) as Array<Record<string, unknown>>;
    expect(list.every((l) => l.hasSales === true)).toBe(true);
  });
});
