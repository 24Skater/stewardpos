import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import { connect, tag, type Harness } from './harness';

/**
 * T-52 end to end: the console provisions a second org over HTTP, its administrator signs in on that
 * org's host, and the app role underneath still sees only that org's rows.
 */
const sendEmail = vi.fn();
vi.mock('../../../../services/email', () => ({ sendEmail }));

// Wrong-password cases here share the sign-in limiter's per-address budget; the limiter itself is tested elsewhere.
// Hoisted: the harness import above loads config before any code in this file would run.
const savedLoginLimit = vi.hoisted(() => {
  const saved = process.env.RATE_LIMIT_MAX_LOGIN_ATTEMPTS;
  process.env.RATE_LIMIT_MAX_LOGIN_ATTEMPTS = '100';
  return saved;
});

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
const ORG_C = '00000000-0000-4000-8000-0000000052c3';
const slugA = `a${mark}`;
const slugB = `b${mark}`;
const hostOf = (slug: string) => `${slug}-stewardpos.app.${ROOT}`;
const original = { ...config.platform };

let h: Harness;

const provision = (body: Record<string, unknown>, auth = `Bearer ${TOKEN}`) =>
  request(app).post('/api/internal/provision').set('Authorization', auth).send(body);
const login = (slug: string, email: string, password: string) =>
  request(app).post('/api/auth/login').set('Host', hostOf(slug)).send({ email, password });

/** The invite token the provisioning email to this address carried (the last one sent). */
const tokenFor = (email: string): string => {
  const call = sendEmail.mock.calls.filter((c) => c[0].to === email).at(-1);
  return /#token=([0-9a-f]{64})/.exec(String(call?.[0].text))![1];
};
const accept = (slug: string, token: string, password: string) =>
  request(app).post('/api/auth/invite/accept').set('Host', hostOf(slug)).send({ token, password });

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
  if (savedLoginLimit === undefined) delete process.env.RATE_LIMIT_MAX_LOGIN_ATTEMPTS;
  else process.env.RATE_LIMIT_MAX_LOGIN_ATTEMPTS = savedLoginLimit;
  Object.assign(config.platform, original);
  await h.query('DELETE FROM products WHERE description = $1', [mark]);
  for (const table of ['audit_logs', 'tender_types', 'user_invites', 'user_roles', 'users', 'roles', 'settings', 'products']) {
    await h.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [[ORG_A, ORG_B, ORG_C]]);
  }
  await h.query('DELETE FROM identities WHERE email ILIKE $1', [`%${mark}%`]);
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [[ORG_A, ORG_B, ORG_C]]);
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
    expect(res.body).toMatchObject({ state: 'ready', orgId: ORG_A, created: true });

    const roles = await h.query('SELECT system_role FROM roles WHERE org_id = $1', [ORG_A]);
    expect(roles.rows.map((r) => r.system_role).sort()).toEqual(['admin', 'reporter', 'standard', 'supervisor']);
    const settings = await h.query('SELECT store_name FROM settings WHERE org_id = $1', [ORG_A]);
    expect(settings.rows).toEqual([{ store_name: `Grace ${mark}` }]);

    // No password was mailed: the owner sets one from the one-time link, then signs in.
    expect(res.body.inviteUrl).toBe(`https://${hostOf(slugA)}/accept-invite#token=${tokenFor(owner)}`);
    expect(sendEmail.mock.calls.at(-1)![0].text).not.toMatch(/password:/i);
    const token = tokenFor(owner);
    expect((await accept(slugB, token, NEW_PASS)).status).toBe(401); // not this org's host
    expect((await accept(slugA, token, 'short')).status).toBe(400); // policy, and the token is not spent
    expect((await accept(slugA, token, NEW_PASS)).status).toBe(200);
    expect((await accept(slugA, token, NEW_PASS)).status).toBe(400); // once only

    const signedIn = await login(slugA, owner, NEW_PASS);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.data.mustChangePassword).toBe(false);
    const session = signedIn.body.data.token as string;
    const asA = (path: string) => request(app).get(path).set('Host', hostOf(slugA)).set('Authorization', `Bearer ${session}`);
    expect((await asA('/api/products')).status).toBe(200);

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

  it('answers 201 with the link when the owner email cannot be sent, and a replay replaces the token', async () => {
    const ownerB = `b-${mark}@example.com`;
    sendEmail.mockResolvedValueOnce({ status: 'logged', detail: 'console adapter' });
    const res = await provision({ orgId: ORG_B, slug: slugB, organizationName: 'B', ownerEmail: ownerB });
    expect(res.status).toBe(201);
    expect(res.body.inviteUrl).toContain(hostOf(slugB));
    const lost = tokenFor(ownerB);

    const retry = await provision({ orgId: ORG_B, slug: slugB, organizationName: 'B', ownerEmail: ownerB });
    expect(retry.status).toBe(200);
    const fresh = tokenFor(ownerB);
    expect(fresh).not.toBe(lost);
    expect((await accept(slugB, lost, NEW_PASS)).status).toBe(400);
    ownerBPass = 'B-chosen-passphrase-42';
    expect((await accept(slugB, fresh, ownerBPass)).status).toBe(200);
    expect((await login(slugB, ownerB, ownerBPass)).status).toBe(200);

    // Once accepted, a replay issues nothing: the owner is never reset.
    const sent = sendEmail.mock.calls.length;
    expect((await provision({ orgId: ORG_B, slug: slugB, organizationName: 'B', ownerEmail: ownerB })).body.inviteUrl).toBeUndefined();
    expect(sendEmail.mock.calls).toHaveLength(sent);
  });

  it('sends an invite, not a 409, for an owner address another org already uses, and links it on the existing password (T-62c)', async () => {
    const res = await provision({ orgId: ORG_C, slug: `c${mark}`, organizationName: 'C', ownerEmail: owner });
    expect(res.status).toBe(201);
    expect(res.body.inviteUrl).toContain(hostOf(`c${mark}`));
    const token = tokenFor(owner);

    // Not linked yet: the address is a stranger in C until its holder proves it, so C's host refuses it.
    expect((await login(`c${mark}`, owner, NEW_PASS)).status).toBe(401);
    // A wrong password does not link, and counts against the identity.
    expect((await accept(`c${mark}`, token, 'not-the-right-passphrase-1')).status).toBe(400);
    expect((await h.query('SELECT identity_id FROM users WHERE org_id = $1', [ORG_C])).rows).toEqual([{ identity_id: null }]);
    expect((await h.query('SELECT password_failed_count FROM identities WHERE lower(email) = lower($1)', [owner])).rows).toEqual([{ password_failed_count: 1 }]);

    const identityState = async () =>
      (await h.query('SELECT password_hash, session_version FROM identities WHERE lower(email) = lower($1)', [owner])).rows[0];
    const before = await identityState();
    expect((await accept(`c${mark}`, token, NEW_PASS)).status).toBe(200);
    expect(await identityState()).toEqual(before); // the existing password was not replaced, and no session was ended

    expect((await login(`c${mark}`, owner, NEW_PASS)).status).toBe(200);
    expect((await login(slugA, owner, NEW_PASS)).status).toBe(200);
    // One identity, a users row in each org.
    expect((await h.query('SELECT count(*)::int AS n FROM users WHERE lower(email) = lower($1)', [owner])).rows[0].n).toBe(2);
    expect((await h.query('SELECT count(*)::int AS n FROM identities WHERE lower(email) = lower($1)', [owner])).rows[0].n).toBe(1);
    expect((await accept(`c${mark}`, token, NEW_PASS)).status).toBe(400); // once only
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
