import { expect, it } from 'vitest';
import { describeSqlite, useFreshSqlite, DEFAULT_ORG, MAIN_REGISTER } from './sqliteHarness';

const OTHER_ORG = '00000000-0000-0000-0000-0000000000ff';

describeSqlite('customer displays on SQLite', () => {
  const h = useFreshSqlite();

  const create = (over: Record<string, unknown> = {}) =>
    h.adapter.createCustomerDisplay({
      orgId: DEFAULT_ORG, registerId: MAIN_REGISTER, isTouch: false, pairingCodePrefix: 'ABCD', pairingCodeHash: 'hash',
      pairingExpiresAt: Date.now() + 60_000, createdBy: null, nowMs: Date.now(), ...over,
    });

  it('creates, lists per org and register, and reads back', async () => {
    const display = await create({ isTouch: true });
    expect(display).toMatchObject({ orgId: DEFAULT_ORG, registerId: MAIN_REGISTER, isTouch: true, tokenHash: null, enrolledAt: null, revokedAt: null });
    expect((await h.adapter.listCustomerDisplays(DEFAULT_ORG, MAIN_REGISTER)).map((d) => d.id)).toEqual([display.id]);
    expect(await h.adapter.listCustomerDisplays(OTHER_ORG)).toEqual([]);
    expect(await h.adapter.getCustomerDisplay(OTHER_ORG, display.id)).toBeNull();
  });

  it('finds candidates by pairing prefix and by token prefix', async () => {
    const display = await create({ pairingCodePrefix: 'ZQ7K' });
    expect((await h.adapter.findCustomerDisplaysByPairingPrefix('ZQ7K')).map((d) => d.id)).toEqual([display.id]);
    await h.adapter.redeemCustomerDisplay(DEFAULT_ORG, display.id, { tokenPrefix: 'sdt_abc', tokenHash: 'h', enrolledAtMs: 5 });
    expect((await h.adapter.findCustomerDisplaysByTokenPrefix('sdt_abc')).map((d) => d.id)).toEqual([display.id]);
  });

  it('redeems once and only inside its own org', async () => {
    const display = await create();
    const payload = { tokenPrefix: 'sdt_x', tokenHash: 'h', enrolledAtMs: 5 };
    expect(await h.adapter.redeemCustomerDisplay(OTHER_ORG, display.id, payload)).toBeNull();
    expect((await h.adapter.redeemCustomerDisplay(DEFAULT_ORG, display.id, payload))?.enrolledAt).toBe(5);
    expect(await h.adapter.redeemCustomerDisplay(DEFAULT_ORG, display.id, payload)).toBeNull();
  });

  it('switches touch and revokes once, scoped to the org', async () => {
    const display = await create();
    expect(await h.adapter.setCustomerDisplayTouch(OTHER_ORG, display.id, true)).toBeNull();
    expect((await h.adapter.setCustomerDisplayTouch(DEFAULT_ORG, display.id, true))?.isTouch).toBe(true);

    expect(await h.adapter.revokeCustomerDisplay(OTHER_ORG, display.id, null, 9)).toBeNull();
    expect((await h.adapter.revokeCustomerDisplay(DEFAULT_ORG, display.id, null, 9))?.revokedAt).toBe(9);
    expect(await h.adapter.revokeCustomerDisplay(DEFAULT_ORG, display.id, null, 10)).toBeNull();
    expect(await h.adapter.listCustomerDisplays(DEFAULT_ORG, MAIN_REGISTER)).toEqual([]);
    expect(await h.adapter.setCustomerDisplayTouch(DEFAULT_ORG, display.id, false)).toBeNull();
  });
});
