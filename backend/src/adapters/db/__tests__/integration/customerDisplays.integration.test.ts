import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, tag, type Harness } from './harness';

/**
 * Customer displays (migration 053) against a real Postgres: org scoping, the guarded redeem, and
 * that prefix lookups return candidates across orgs (the one deliberate cross-org path).
 */
let h: Harness;
const mark = tag();
let orgA: string;
let orgB: string;
let registerId: string;

const newDisplay = (over: Record<string, unknown> = {}) =>
  h.adapter.createCustomerDisplay({
    orgId: orgA, registerId, isTouch: false, pairingCodePrefix: 'ABCD', pairingCodeHash: 'hash',
    pairingExpiresAt: Date.now() + 60_000, createdBy: null, nowMs: Date.now(), ...over,
  });

beforeAll(async () => {
  h = await connect();
  const insertOrg = async (n: string) =>
    String((await h.query('INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id', [`${mark} ${n}`, `${mark}-${n}`])).rows[0].id);
  orgA = await insertOrg('a');
  orgB = await insertOrg('b');
  const location = await h.query('INSERT INTO locations (org_id, name, slug) VALUES ($1, $2, $3) RETURNING id', [orgA, `${mark} loc`, `${mark}-loc`]);
  const register = await h.adapter.createRegister({
    org_id: orgA, location_id: String(location.rows[0].id), name: `${mark} reg`, register_number: 1, display_code: `${mark}-R1`,
  });
  if (typeof register === 'string') throw new Error(`expected a register row, got ${register}`);
  registerId = String(register.id);
});

afterAll(async () => {
  await h.query('DELETE FROM customer_displays WHERE org_id IN ($1, $2)', [orgA, orgB]);
  await h.query('DELETE FROM registers WHERE org_id = $1', [orgA]);
  await h.query('DELETE FROM locations WHERE org_id = $1', [orgA]);
  await h.query('DELETE FROM organizations WHERE id IN ($1, $2)', [orgA, orgB]);
  await h.close();
});

describe('customer displays on Postgres', () => {
  it('creates, lists per org and register, and reads back', async () => {
    const display = await newDisplay({ isTouch: true });
    expect(display).toMatchObject({ orgId: orgA, registerId, isTouch: true, tokenHash: null, enrolledAt: null, revokedAt: null });
    expect((await h.adapter.listCustomerDisplays(orgA, registerId)).map((d) => d.id)).toContain(display.id);
    expect(await h.adapter.listCustomerDisplays(orgB)).toEqual([]);
    expect((await h.adapter.getCustomerDisplay(orgA, display.id))?.id).toBe(display.id);
    expect(await h.adapter.getCustomerDisplay(orgB, display.id)).toBeNull();
  });

  it('finds candidates by pairing prefix and by token prefix (system path)', async () => {
    const display = await newDisplay({ pairingCodePrefix: 'ZQ7K' });
    expect((await h.adapter.findCustomerDisplaysByPairingPrefix('ZQ7K')).map((d) => d.id)).toEqual([display.id]);
    await h.adapter.redeemCustomerDisplay(orgA, display.id, { tokenPrefix: `sdt_${mark}`, tokenHash: 'h', enrolledAtMs: Date.now() });
    expect((await h.adapter.findCustomerDisplaysByTokenPrefix(`sdt_${mark}`)).map((d) => d.id)).toEqual([display.id]);
  });

  it('redeems once, even for the same code twice, and only inside its own org', async () => {
    const display = await newDisplay();
    const payload = { tokenPrefix: 'sdt_x', tokenHash: 'h', enrolledAtMs: Date.now() };
    expect(await h.adapter.redeemCustomerDisplay(orgB, display.id, payload)).toBeNull();
    expect((await h.adapter.redeemCustomerDisplay(orgA, display.id, payload))?.enrolledAt).not.toBeNull();
    expect(await h.adapter.redeemCustomerDisplay(orgA, display.id, payload)).toBeNull();
  });

  it('switches touch and revokes once, scoped to the org, and a revoked one is not listed or redeemable', async () => {
    const display = await newDisplay();
    expect(await h.adapter.setCustomerDisplayTouch(orgB, display.id, true)).toBeNull();
    expect((await h.adapter.setCustomerDisplayTouch(orgA, display.id, true))?.isTouch).toBe(true);

    expect(await h.adapter.revokeCustomerDisplay(orgB, display.id, null, Date.now())).toBeNull();
    expect((await h.adapter.revokeCustomerDisplay(orgA, display.id, null, Date.now()))?.revokedAt).not.toBeNull();
    expect(await h.adapter.revokeCustomerDisplay(orgA, display.id, null, Date.now())).toBeNull();
    expect((await h.adapter.listCustomerDisplays(orgA, registerId)).map((d) => d.id)).not.toContain(display.id);
    expect(await h.adapter.redeemCustomerDisplay(orgA, display.id, { tokenPrefix: 'p', tokenHash: 'h', enrolledAtMs: 1 })).toBeNull();
    expect(await h.adapter.setCustomerDisplayTouch(orgA, display.id, false)).toBeNull();
  });

  it('is removed with its register', async () => {
    const location = await h.query('SELECT id FROM locations WHERE org_id = $1', [orgA]);
    const reg = await h.adapter.createRegister({
      org_id: orgA, location_id: String(location.rows[0].id), name: `${mark} reg2`, register_number: 2, display_code: `${mark}-R2`,
    });
    if (typeof reg === 'string') throw new Error('expected a register');
    const display = await newDisplay({ registerId: String(reg.id) });
    await h.query('DELETE FROM registers WHERE id = $1', [String(reg.id)]);
    expect(await h.adapter.getCustomerDisplay(orgA, display.id)).toBeNull();
  });
});
