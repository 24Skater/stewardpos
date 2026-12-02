import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import { connect, tag, type Harness } from './harness';

/**
 * T-52 end to end: the console provisions a second org over HTTP, its administrator signs in on that
 * org's host, and the app role underneath still sees only that org's rows.
 */
const sendEmail = vi.fn();
vi.mock('../../../../services/email', () => ({ sendEmail }));

const { default: config } = await import('../../../../config');
const { default: app } = await import('../../../../app');
const { default: db } = await import('../../../../services/database');
const { closeSystemPool } = await import('../../../../services/systemDb');
const { resetPlatformClient } = await import('../../../../services/platform/entitlements');
const { clearHostOrgCache } = await import('../../../../services/platform/access');

const TOKEN = 'stw_svc_pos_integration-secret';
const ROOT = 'platform.test';
const mark = tag();
/** Org B's owner password, once the retry has mailed and stored it. */
let ownerBPass = '';
const NEW_PASS = 'A-chosen-passphrase-42';
const ORG_A = '00000000-0000-4000-8000-0000000052a1';
const ORG_B = '00000000-0000-4000-8000-0000000052b2';
const slugA = `a${mark}`;
const slugB = `b${mark}`;
const hostOf = (slug: string) => `${slug}-stewardpos.app.${ROOT}`;
const original = { ...config.platform };

let h: Harness;

const provision = (body: Record<string, unknown>, auth = `Bearer ${TOKEN}`) =>
  request(app).post('/api/internal/provision').set('Authorization', auth).send(body);
const login = (slug: string, email: string, password: string) =>
  request(app).post('/api/auth/login').set('Host', hostOf(slug)).send({ email, password });

/** The temporary password the provisioning email to this address carried. */
const passwordFor = (email: string): string => {
  const call = sendEmail.mock.calls.find((c) => c[0].to === email);
  return /Temporary password: (\S+)/.exec(String(call?.[0].text))![1];
};

beforeAll(async () => {
  h = await connect();
  Object.assign(config.platform, { rootDomain: ROOT, serviceToken: TOKEN });
  sendEmail.mockResolvedValue({ status: 'sent', detail: 'ok' });
  // The default org's data, which no provisioned org may ever see.
  await h.query("INSERT INTO products (name, base_price_cents, category, description) VALUES ($1, 100, 'c', $2)", [`${mark}-default-product`, mark]);
}, 30_000);

afterEach(() => {
  resetPlatformClient(undefined);
  clearHostOrgCache();
});

afterAll(async () => {
  Object.assign(config.platform, original);
  await h.query('DELETE FROM products WHERE description = $1', [mark]);
  for (const table of ['audit_logs', 'user_roles', 'users', 'roles', 'settings', 'products']) {
    await h.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [[ORG_A, ORG_B]]);
  }
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [[ORG_A, ORG_B]]);
  await closeSystemPool();
  await Promise.all([h.close(), db.close()]);
});

describe('provisioning a second org', () => {
  const owner = `owner-${mark}@example.com`;

  it('rejects a bad token and creates nothing', async () => {
    const res = await provision({ orgId: ORG_A, slug: slugA, organizationName: 'A' }, 'Bearer stw_svc_pos_wrong');
    expect(res.status).toBe(401);
    expect((await h.query('SELECT 1 FROM organizations WHERE id = $1', [ORG_A])).rows).toHaveLength(0);
  });

  it('creates the org, roles, settings and a working administrator', async () => {
    const res = await provision({ orgId: ORG_A, slug: slugA, organizationName: `Grace ${mark}`, ownerEmail: owner });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ state: 'ready', orgId: ORG_A, created: true });

    const roles = await h.query('SELECT system_role FROM roles WHERE org_id = $1', [ORG_A]);
    expect(roles.rows.map((r) => r.system_role).sort()).toEqual(['admin', 'reporter', 'standard', 'supervisor']);
    const settings = await h.query('SELECT store_name FROM settings WHERE org_id = $1', [ORG_A]);
    expect(settings.rows).toEqual([{ store_name: `Grace ${mark}` }]);

    // The emailed password is temporary: it signs in, but nothing else works until it is replaced.
    const signedIn = await login(slugA, owner, passwordFor(owner));
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.data.mustChangePassword).toBe(true);
    const token = signedIn.body.data.token as string;
    const asTemp = (method: 'get' | 'post', path: string) =>
      request(app)[method](path).set('Host', hostOf(slugA)).set('Authorization', `Bearer ${token}`);

    const blocked = await asTemp('get', '/api/products');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const wrong = await asTemp('post', '/api/auth/password').send({ currentPassword: 'nope', newPassword: NEW_PASS });
    expect(wrong.status).toBe(401);
    const changed = await asTemp('post', '/api/auth/password').send({ currentPassword: passwordFor(owner), newPassword: NEW_PASS });
    expect(changed.status).toBe(200);
    expect((await asTemp('get', '/api/products')).status).toBe(200);

    const again = await login(slugA, owner, NEW_PASS);
    expect(again.body.data.mustChangePassword).toBe(false);
  });

  it('shows the new admin only its own org', async () => {
    const token = (await login(slugA, owner, NEW_PASS)).body.data.token as string;
    const asA = (path: string) => request(app).get(path).set('Host', hostOf(slugA)).set('Authorization', `Bearer ${token}`);

    const products = await asA(`/api/products?q=${mark}`);
    expect(products.status).toBe(200);
    expect((products.body.data as { name: string }[]).map((p) => p.name)).not.toContain(`${mark}-default-product`);
    expect((await asA('/api/admin/settings')).body.data.storeName).toBe(`Grace ${mark}`);
  });

  it('is idempotent on the console org id: a replay changes nothing and sends nothing once the password is chosen', async () => {
    const sent = sendEmail.mock.calls.length;
    const res = await provision({ orgId: ORG_A, slug: slugA, organizationName: 'Renamed since', ownerEmail: owner });
    expect(res.status).toBe(200);
    expect(res.body.created).toBe(false);
    expect(sendEmail.mock.calls).toHaveLength(sent);
    const rows = await h.query('SELECT (SELECT COUNT(*) FROM users WHERE org_id = $1)::int AS users, (SELECT name FROM organizations WHERE id = $1) AS name', [ORG_A]);
    expect(rows.rows[0]).toEqual({ users: 1, name: `Grace ${mark}` });
  });

  it('refuses a replay under a different slug', async () => {
    const res = await provision({ orgId: ORG_A, slug: `z${mark}`, organizationName: 'Grace' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('slug_mismatch');
  });

  it('refuses a slug another org holds, as a permanent 409', async () => {
    const res = await provision({ orgId: ORG_B, slug: slugA, organizationName: 'B' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('slug_taken');
    expect((await h.query('SELECT 1 FROM organizations WHERE id = $1', [ORG_B])).rows).toHaveLength(0);
  });

  it('answers 502 when the owner email cannot be sent, and a retry mails a fresh password', async () => {
    const ownerB = `b-${mark}@example.com`;
    sendEmail.mockResolvedValueOnce({ status: 'logged', detail: 'console adapter' });
    const res = await provision({ orgId: ORG_B, slug: slugB, organizationName: 'B', ownerEmail: ownerB });
    expect(res.status).toBe(502);
    const lost = passwordFor(ownerB);

    const retry = await provision({ orgId: ORG_B, slug: slugB, organizationName: 'B', ownerEmail: ownerB });
    expect(retry.status).toBe(200);
    const fresh = sendEmail.mock.calls.filter((c) => c[0].to === ownerB).at(-1)![0].text as string;
    const freshPassword = /Temporary password: (\S+)/.exec(fresh)![1];
    expect(freshPassword).not.toBe(lost);
    ownerBPass = freshPassword;
    expect((await login(slugB, ownerB, lost)).status).toBe(401);
    expect((await login(slugB, ownerB, freshPassword)).status).toBe(200);

    // A replay whose mail cannot be sent must not invalidate the password already mailed.
    sendEmail.mockResolvedValueOnce({ status: 'logged', detail: 'console adapter' });
    const failed = await provision({ orgId: ORG_B, slug: slugB, organizationName: 'B', ownerEmail: ownerB });
    expect(failed.status).toBe(502);
    expect((await login(slugB, ownerB, freshPassword)).status).toBe(200);
  });

  it('refuses an owner address already used by another org', async () => {
    const res = await provision({ orgId: '00000000-0000-4000-8000-0000000052c3', slug: `c${mark}`, organizationName: 'C', ownerEmail: owner });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('owner_email_taken');
    expect((await h.query('SELECT 1 FROM organizations WHERE slug = $1', [`c${mark}`])).rows).toHaveLength(0);
  });
});

describe('the host decides the tenant', () => {
  const owner = `owner-${mark}@example.com`;

  it("refuses an org's user on another org's host, or on a non-tenant host, as a wrong password", async () => {
    const pass = NEW_PASS;
    expect((await login(slugB, owner, pass)).status).toBe(401);
    const bare = await request(app).post('/api/auth/login').set('Host', 'localhost:3000').send({ email: owner, password: pass });
    expect(bare.status).toBe(401);
  });

  it("refuses a session token used on another org's host", async () => {
    const pass = NEW_PASS;
    const token = (await login(slugA, owner, pass)).body.data.token as string;
    const res = await request(app).get('/api/products').set('Host', hostOf(slugB)).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('leaves a standalone install alone: hosts are ignored with no root domain', async () => {
    config.platform.rootDomain = undefined;
    try {
      const pass = NEW_PASS;
      expect((await request(app).post('/api/auth/login').set('Host', 'anything.test').send({ email: owner, password: pass })).status).toBe(200);
      expect((await provision({ orgId: ORG_B, slug: slugB, organizationName: 'B' })).status).toBe(404);
    } finally {
      config.platform.rootDomain = ROOT;
    }
  });
});

describe('entitlement states, against a real session', () => {
  const owner = `owner-${mark}@example.com`;
  const fake = (state: string | undefined) => ({ getState: vi.fn().mockResolvedValue(state) }) as never;

  async function asOwner() {
    const pass = NEW_PASS;
    const token = (await login(slugA, owner, pass)).body.data.token as string;
    return (method: 'get' | 'post', path: string) => request(app)[method](path).set('Host', hostOf(slugA)).set('Authorization', `Bearer ${token}`);
  }

  it.each([
    ['ACTIVE', false, false],
    ['READ_ONLY', false, true],
    ['REVOKED', true, true],
    [undefined, true, true],
  ])('%s: read blocked=%s, write blocked=%s', async (state, readBlocked, writeBlocked) => {
    const call = await asOwner();
    resetPlatformClient(fake(state));
    // An allowed write still fails validation (400); only a blocked one is 403.
    expect((await call('get', '/api/products')).status === 403).toBe(readBlocked);
    expect((await call('post', '/api/products').send({})).status === 403).toBe(writeBlocked);
  });
});

describe('changing the password', () => {
  it('counts wrong current passwords toward the same lockout as sign-in', async () => {
    const ownerB = `b-${mark}@example.com`;
    const call = (token: string, currentPassword: string) =>
      request(app).post('/api/auth/password').set('Host', hostOf(slugB)).set('Authorization', `Bearer ${token}`)
        .send({ currentPassword, newPassword: 'Another-chosen-passphrase-7' });
    const good = ownerBPass;
    const token = (await login(slugB, ownerB, good)).body.data.token as string;

    const limit = config.security.passwordMaxFailures;
    config.security.passwordMaxFailures = 3;
    try {
      for (let i = 0; i < 3; i += 1) expect((await call(token, 'wrong-wrong-wrong')).status).toBe(401);
      // Locked now: even the right password is refused.
      expect((await call(token, good)).status).toBe(401);
    } finally {
      config.security.passwordMaxFailures = limit;
    }
  });
});
