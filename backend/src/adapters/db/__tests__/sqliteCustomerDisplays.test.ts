import { expect, it } from 'vitest';
import { DEFAULT_ORG, describeSqlite, MAIN_REGISTER, useFreshSqlite } from './sqliteHarness';

/** Customer display pairing rows on SQLite: mirrors the Postgres adapter method for method. */

const newDisplay = (isTouch = false) => ({
  registerId: MAIN_REGISTER,
  isTouch,
  pairingCodePrefix: 'ABCD',
  pairingCodeHash: 'hash',
  pairingExpiresAt: Date.now() + 60_000,
  createdBy: null,
});

describeSqlite('customer displays on SQLite', () => {
  const h = useFreshSqlite();

  it('creates a waiting display in the register org, and refuses an unknown register', async () => {
    const created = await h.adapter.createCustomerDisplay(newDisplay(true));

    expect(created).toMatchObject({ orgId: DEFAULT_ORG, registerId: MAIN_REGISTER, isTouch: true, enrolledAt: null, tokenHash: null, revokedAt: null });
    expect(await h.adapter.createCustomerDisplay({ ...newDisplay(), registerId: 'missing' })).toBeNull();
  });

  it('redeems a code once and finds the display by token prefix', async () => {
    const created = (await h.adapter.createCustomerDisplay(newDisplay()))!;
    const payload = { tokenPrefix: 'sdt_00000001', tokenHash: 'tokenhash', enrolledAt: Date.now() };

    expect(await h.adapter.getCustomerDisplaysByPairingPrefix('ABCD')).toHaveLength(1);
    expect(await h.adapter.redeemCustomerDisplay(String(created.id), payload)).toMatchObject({ tokenHash: 'tokenhash' });
    expect(await h.adapter.redeemCustomerDisplay(String(created.id), payload)).toBeNull();
    expect(await h.adapter.getCustomerDisplaysByTokenPrefix('sdt_00000001')).toHaveLength(1);
    expect(await h.adapter.getCustomerDisplaysByTokenPrefix('sdt_other')).toHaveLength(0);
  });

  it('lists only live displays, switches touch, and revokes once', async () => {
    const live = (await h.adapter.createCustomerDisplay(newDisplay()))!;
    const gone = (await h.adapter.createCustomerDisplay(newDisplay()))!;

    expect(await h.adapter.setCustomerDisplayTouch(String(live.id), true)).toMatchObject({ isTouch: true });
    expect(await h.adapter.revokeCustomerDisplay(String(gone.id), null)).toMatchObject({ revokedAt: expect.any(Number) });
    expect(await h.adapter.revokeCustomerDisplay(String(gone.id), null)).toBeNull();
    expect(await h.adapter.setCustomerDisplayTouch(String(gone.id), true)).toBeNull();
    expect(await h.adapter.redeemCustomerDisplay(String(gone.id), { tokenPrefix: 'x', tokenHash: 'y', enrolledAt: 1 })).toBeNull();

    expect((await h.adapter.listCustomerDisplays(MAIN_REGISTER)).map((d) => d.id)).toEqual([live.id]);
    expect(await h.adapter.getCustomerDisplayById(String(gone.id))).toMatchObject({ revokedAt: expect.any(Number) });
    expect(await h.adapter.getCustomerDisplayById('missing')).toBeNull();
  });
});

describeSqlite('display states on SQLite', () => {
  const h = useFreshSqlite();
  const state = (updatedAt: number, hasSale = true) => ({ registerId: MAIN_REGISTER, snapshot: { lines: [], paymentStatus: 'cart' }, baseCents: 1000, hasSale, updatedAt });

  it('stores one sale per register, bumps the version, and refuses an older report', async () => {
    expect(await h.adapter.getDisplayState(MAIN_REGISTER)).toBeNull();

    expect(await h.adapter.saveDisplayState(state(200))).toBe(true);
    expect(await h.adapter.getDisplayState(MAIN_REGISTER)).toMatchObject({ orgId: DEFAULT_ORG, version: 1, baseCents: 1000, choice: null, updatedAt: 200, snapshot: { paymentStatus: 'cart' } });
    expect(await h.adapter.saveDisplayState(state(100))).toBe(false);
    expect(await h.adapter.saveDisplayState(state(300))).toBe(true);
    expect(await h.adapter.getDisplayState(MAIN_REGISTER)).toMatchObject({ version: 2, updatedAt: 300 });
    expect(await h.adapter.saveDisplayState({ ...state(400), registerId: 'missing' })).toBe(false);
  });

  it('takes a tip pick only against the version it was priced on, and keeps it while there is a sale', async () => {
    await h.adapter.saveDisplayState(state(100));
    const pick = { snapshot: { lines: [], paymentStatus: 'cart', tipCents: 150 }, choice: { id: 'c1', tip: { presetBps: 1500 } }, updatedAt: 150 };

    expect(await h.adapter.saveDisplayTipChoice(MAIN_REGISTER, 99, pick)).toBe(false);
    expect(await h.adapter.saveDisplayTipChoice(MAIN_REGISTER, 1, pick)).toBe(true);
    expect(await h.adapter.getDisplayState(MAIN_REGISTER)).toMatchObject({ version: 2, choice: { id: 'c1' } });

    await h.adapter.saveDisplayState(state(200));
    expect(await h.adapter.getDisplayState(MAIN_REGISTER)).toMatchObject({ version: 3, choice: { id: 'c1' } });
    await h.adapter.saveDisplayState(state(300, false));
    expect(await h.adapter.getDisplayState(MAIN_REGISTER)).toMatchObject({ choice: null });
  });
});
