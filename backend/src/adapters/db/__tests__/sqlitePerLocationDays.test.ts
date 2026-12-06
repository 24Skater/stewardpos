import { beforeEach, expect, it } from 'vitest';
import {
  backdate,
  DEFAULT_ORG,
  describeSqlite,
  MAIN_REGISTER,
  seedProduct,
  useFreshSqlite,
} from './sqliteHarness';
import type { ReportRange } from '../reports.types';

/**
 * T-78 on SQLite: a sale counts on the calendar day of its register's location zone, falling back to
 * the store zone when the location has none. The store is in Los Angeles; two locations set New York
 * and Los Angeles themselves, and the main location (the migrated default) inherits.
 *
 * Range for 2001-01-10, written out the way `parseRange` does: the store zone's bounds, plus New
 * York's own bounds for the same calendar day.
 */
const LA_DAY = { from: Date.parse('2001-01-10T08:00:00.000Z'), to: Date.parse('2001-01-11T07:59:59.999Z') };
const NY_DAY = { from: Date.parse('2001-01-10T05:00:00.000Z'), to: Date.parse('2001-01-11T04:59:59.999Z') };
const RANGE: ReportRange = { ...LA_DAY, zones: [{ timezone: 'America/New_York', ...NY_DAY }] };
const at = (iso: string) => Date.parse(iso);

describeSqlite('per-location days on SQLite', () => {
  const h = useFreshSqlite();
  const ids = {} as Record<'ny' | 'nyReg' | 'la' | 'laReg' | 'product' | 'variant', string>;

  const sale = async (when: string, registerId: string | null, total = 10) => {
    const order = await h.adapter.createOrder({
      items: [{ productId: ids.product, variantId: ids.variant, nameSnapshot: 'Beans', quantity: 1, unitPrice: total, lineTotal: total }],
      subtotal: total, discountTotal: 0, taxTotal: 0, total, paymentMethod: 'Cash', registerId,
      payments: [{ method: 'cash', amount: total }],
    });
    backdate(h.db, 'orders', String(order.id), at(when));
  };

  beforeEach(async () => {
    await h.adapter.updateSettings({ timezone: 'America/Los_Angeles' });
    const seeded = await seedProduct(h.adapter, 'Beans', 10);
    ids.product = seeded.productId;
    ids.variant = seeded.variantId;
    const mk = async (name: string, slug: string, timezone: string, n: number) => {
      const loc = (await h.adapter.createLocation({ org_id: DEFAULT_ORG, name, slug, timezone })) as Record<string, unknown>;
      const reg = (await h.adapter.createRegister({
        org_id: DEFAULT_ORG, location_id: String(loc.id), name, register_number: n, display_code: `${slug}-01`, type: 'fixed', has_cash_drawer: true,
      })) as Record<string, unknown>;
      return { loc: String(loc.id), reg: String(reg.id) };
    };
    const ny = await mk('New York', 'ny', 'America/New_York', 1);
    const la = await mk('Los Angeles', 'la', 'America/Los_Angeles', 1);
    Object.assign(ids, { ny: ny.loc, nyReg: ny.reg, la: la.loc, laReg: la.reg });

    await sale('2001-01-11T04:30:00.000Z', ids.nyReg); // 23:30 on 10 January in New York
    await sale('2001-01-11T07:30:00.000Z', ids.laReg); // 23:30 on 10 January in Los Angeles
    await sale('2001-01-11T05:30:00.000Z', ids.nyReg); // 00:30 on 11 January in New York: next day there
    await sale('2001-01-10T07:30:00.000Z', ids.laReg); // 23:30 on 9 January in Los Angeles: before
  });

  it('counts each sale on its own location day, and the org-wide total is the sum of the locations', async () => {
    const all = await h.adapter.getSalesTotals(RANGE);
    const ny = await h.adapter.getSalesTotals(RANGE, { locationIds: [ids.ny] });
    const la = await h.adapter.getSalesTotals(RANGE, { locationIds: [ids.la] });

    expect([ny.orderCount, la.orderCount, all.orderCount]).toEqual([1, 1, 2]);
    expect(all.net).toBe(ny.net + la.net);
    expect(await h.adapter.getSalesByDay(RANGE)).toEqual([{ date: '2001-01-10', orderCount: 2, gross: 20, net: 20 }]);
  });

  it('buckets the other days by their local date too', async () => {
    const wide: ReportRange = {
      from: at('2001-01-09T08:00:00.000Z'),
      to: at('2001-01-11T07:59:59.999Z'),
      zones: [{ timezone: 'America/New_York', from: at('2001-01-09T05:00:00.000Z'), to: at('2001-01-11T04:59:59.999Z') }],
    };
    // New York's 00:30 on the 11th is outside this New York range; Los Angeles's 23:30 on the 9th is inside.
    expect((await h.adapter.getSalesByDay(wide)).map((d) => [d.date, d.orderCount])).toEqual([
      ['2001-01-09', 1],
      ['2001-01-10', 2],
    ]);
  });

  it('keeps register-less sales and locations without a zone on the store zone', async () => {
    await sale('2001-01-10T09:00:00.000Z', null); // 01:00 on 10 January in Los Angeles
    await sale('2001-01-10T09:30:00.000Z', MAIN_REGISTER); // the main location has no zone of its own

    expect((await h.adapter.getSalesByDay(RANGE))[0].orderCount).toBe(4);
    expect((await h.adapter.getSalesByCashier(RANGE))[0].orderCount).toBe(4);
  });

  it('reads the hourly report in the store zone for a location with no zone, as T-74 reads days', async () => {
    await sale('2001-01-10T06:30:00.000Z', MAIN_REGISTER); // 22:30 on 9 January in Los Angeles
    const day9: ReportRange = { from: at('2001-01-09T08:00:00.000Z'), to: at('2001-01-10T07:59:59.999Z') };

    expect(await h.adapter.getRegisterHourly(day9, MAIN_REGISTER)).toEqual([{ hour: 22, orderCount: 1, net: 10 }]);
    expect((await h.adapter.getSalesByDay(day9))[0].date).toBe('2001-01-09');
  });

  it('reads the hourly report in the location zone, on that zone\'s days', async () => {
    const hourly = await h.adapter.getRegisterHourly(RANGE, ids.nyReg);

    expect(hourly).toEqual([{ hour: 23, orderCount: 1, net: 10 }]);
  });

  it('stores no zone for a location created without one, and reports whether it has sales', async () => {
    const created = (await h.adapter.createLocation({ org_id: DEFAULT_ORG, name: 'Kiosk', slug: 'kiosk' })) as Record<string, unknown>;
    expect(created.timezone).toBeNull();

    const cleared = (await h.adapter.updateLocation(ids.ny, { timezone: null })) as Record<string, unknown>;
    expect(cleared.timezone).toBeNull();

    const list = (await h.adapter.getLocations(DEFAULT_ORG)) as Array<Record<string, unknown>>;
    expect(list.find((l) => l.id === ids.la)?.hasSales).toBe(true);
    expect(list.find((l) => l.id === created.id)?.hasSales).toBe(false);
    expect(await h.adapter.listLocationTimezones()).toEqual(['America/Los_Angeles']);
  });
});
