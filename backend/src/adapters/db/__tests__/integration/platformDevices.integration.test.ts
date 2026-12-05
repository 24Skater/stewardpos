import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { connect, tag, type Harness } from './harness';

/**
 * T-52 review H1: a device token and an API key name an org just as a session does, so the host and
 * the subscription apply to them too. Register and display tokens are real, minted by pairing.
 */
vi.mock('../../../../services/email', () => ({ sendEmail: vi.fn() }));

const { default: config } = await import('../../../../config');
const { default: app } = await import('../../../../app');
const { default: db } = await import('../../../../services/database');
const { closeSystemPool } = await import('../../../../services/systemDb');
const { resetPlatformClient } = await import('../../../../services/platform/entitlements');
const { clearHostOrgCache } = await import('../../../../services/platform/access');
const { runWithOrg } = await import('../../../../services/orgContext');
const { issuePairingCode } = await import('../../../../services/registerEnrolment');
const { issueDisplayPairingCode } = await import('../../../../services/customerDisplays');

const TOKEN = 'stw_svc_pos_integration-secret-0123456789abcdef';
const ROOT = 'platform.test';
const ORG = '00000000-0000-4000-8000-0000000052d1';
const mark = tag();
const slug = `d${mark}`;
const otherSlug = `e${mark}`;
const hostOf = (s: string) => `${s}-stewardpos.app.${ROOT}`;
const original = { ...config.platform };

let h: Harness;
let registerId: string;
let registerToken: string;
let displayToken: string;
const apiKey = `spk_${mark.replace(/[^0-9a-f]/g, '0').padEnd(8, '0').slice(0, 8)}_${'ab'.repeat(32)}`;
const fake = (state: string) => ({ getState: async () => state }) as never;

beforeAll(async () => {
  h = await connect();
  Object.assign(config.platform, { rootDomain: ROOT, serviceToken: TOKEN });
  const provisioned = await request(app)
    .post('/api/internal/provision')
    .set('Authorization', `Bearer ${TOKEN}`)
    .send({ orgId: ORG, slug, organizationName: 'Devices' });
  expect(provisioned.status).toBe(201);

  const location = await h.query('INSERT INTO locations (org_id, name, slug) VALUES ($1, $2, $3) RETURNING id', [ORG, 'Main', 'main']);
  const register = await h.query(
    "INSERT INTO registers (org_id, location_id, name, register_number, display_code) VALUES ($1, $2, 'R1', 1, $3) RETURNING id",
    [ORG, location.rows[0].id, `${mark}-REG`]
  );
  registerId = String(register.rows[0].id);

  const adapter = db.getAdapter();
  const pairing = await runWithOrg(ORG, () => issuePairingCode(adapter, registerId, null));
  if (typeof pairing === 'string') throw new Error(pairing);
  const paired = await request(app).post('/api/registers/pair').set('Host', hostOf(slug)).send({ code: pairing.code });
  expect(paired.status).toBe(201);
  registerToken = paired.body.data.token;

  const display = await runWithOrg(ORG, () => issueDisplayPairingCode(adapter, registerId, { isTouch: false, userId: null }));
  if (typeof display === 'string') throw new Error(display);
  const displayPaired = await request(app).post('/api/display/pair').set('Host', hostOf(slug)).send({ code: display.code });
  expect(displayPaired.status).toBe(201);
  displayToken = displayPaired.body.data.token;

  await h.as(ORG).createApiKey({
    name: `${mark} key`,
    keyPrefix: apiKey.split('_').slice(0, 2).join('_'),
    keyHash: bcrypt.hashSync(apiKey, 4),
    scopes: ['read', 'write'],
    rateLimit: 1000,
  });
}, 60_000);

afterEach(() => {
  resetPlatformClient(undefined);
  clearHostOrgCache();
});

afterAll(async () => {
  Object.assign(config.platform, original);
  for (const table of ['audit_logs', 'tender_types', 'customer_displays', 'register_credentials', 'api_keys', 'registers', 'locations', 'settings', 'roles']) {
    await h.query(`DELETE FROM ${table} WHERE org_id = $1`, [ORG]);
  }
  await h.query('DELETE FROM organizations WHERE id = $1', [ORG]);
  await closeSystemPool();
  await Promise.all([h.close(), db.close()]);
});

const heartbeat = (host: string) =>
  request(app).post(`/api/registers/${registerId}/heartbeat`).set('Host', host).set('X-Register-Token', registerToken);
const stream = (host: string) => request(app).get('/api/display/stream').set('Host', host).set('X-Display-Token', displayToken);
const keyed = (host: string) => request(app).get('/api/products').set('Host', host).set('X-API-Key', apiKey);

describe('a register token', () => {
  it('works on its own host', async () => {
    expect((await heartbeat(hostOf(slug))).status).toBe(200);
  });

  it("is refused on another org's host", async () => {
    expect((await heartbeat(hostOf(otherSlug))).status).toBe(401);
  });

  it('is refused when the subscription is revoked, and for writes when read-only', async () => {
    resetPlatformClient(fake('REVOKED'));
    const revoked = await heartbeat(hostOf(slug));
    expect(revoked.status).toBe(403);
    expect(revoked.body.code).toBe('SUBSCRIPTION_REVOKED');

    resetPlatformClient(fake('READ_ONLY'));
    expect((await heartbeat(hostOf(slug))).body.code).toBe('SUBSCRIPTION_READ_ONLY');
  });
});

describe('a display token', () => {
  it("is refused on another org's host", async () => {
    expect((await stream(hostOf(otherSlug))).status).toBe(401);
  });

  it('cannot open the stream when the subscription is revoked', async () => {
    resetPlatformClient(fake('REVOKED'));
    const res = await stream(hostOf(slug));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('SUBSCRIPTION_REVOKED');
  });
});

describe('pairing', () => {
  it('hands out no token on a lapsed subscription', async () => {
    const pairing = await runWithOrg(ORG, () => issuePairingCode(db.getAdapter(), registerId, null));
    if (typeof pairing === 'string') throw new Error(pairing);
    resetPlatformClient(fake('REVOKED'));
    const res = await request(app).post('/api/registers/pair').set('Host', hostOf(slug)).send({ code: pairing.code });
    expect(res.status).toBe(403);
    expect(res.body.data).toBeUndefined();

    // Refused before the code was spent: once the subscription is back, the same code still works.
    resetPlatformClient(undefined);
    const retried = await request(app).post('/api/registers/pair').set('Host', hostOf(slug)).send({ code: pairing.code });
    expect(retried.status).toBe(201);
  });
});

describe('an open display stream', () => {
  it('ends when the display is revoked or the subscription lapses', async () => {
    const { streamMayContinue } = await import('../../../../api/routes/display');
    expect(await streamMayContinue({ revokedAt: null }, ORG)).toBe(true);
    expect(await streamMayContinue({ revokedAt: Date.now() }, ORG)).toBe(false);
    expect(await streamMayContinue(null, ORG)).toBe(false);
    resetPlatformClient(fake('REVOKED'));
    expect(await streamMayContinue({ revokedAt: null }, ORG)).toBe(false);
    resetPlatformClient(fake('READ_ONLY'));
    expect(await streamMayContinue({ revokedAt: null }, ORG)).toBe(true);
  });
});

describe('an API key', () => {
  it('works on its own host and is refused on another', async () => {
    expect((await keyed(hostOf(slug))).status).toBe(200);
    expect((await keyed(hostOf(otherSlug))).status).toBe(401);
  });

  it('is blocked at checkout when read-only, and entirely when revoked', async () => {
    resetPlatformClient(fake('READ_ONLY'));
    const checkout = await request(app).post('/api/orders').set('Host', hostOf(slug)).set('X-API-Key', apiKey).send({});
    expect(checkout.status).toBe(403);
    expect(checkout.body.code).toBe('SUBSCRIPTION_READ_ONLY');
    expect((await keyed(hostOf(slug))).status).toBe(200);

    resetPlatformClient(fake('REVOKED'));
    expect((await keyed(hostOf(slug))).status).toBe(403);
  });
});
