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
