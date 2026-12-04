import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { connect, tag, type Harness } from './harness';

/**
 * T-62d end to end: one person in two hosted orgs lists them, switches with a one-time hand-off, and every
 * read after it is the other org's. Real routes, the app role underneath.
 */
// Several refused sign-ins and redemptions below share the per-IP failure budget; the limiter is tested elsewhere.
const savedLoginLimit = vi.hoisted(() => {
  const saved = process.env.RATE_LIMIT_MAX_LOGIN_ATTEMPTS;
  process.env.RATE_LIMIT_MAX_LOGIN_ATTEMPTS = '100';
  return saved;
});

const { default: config } = await import('../../../../config');
const { default: app } = await import('../../../../app');
const { default: db } = await import('../../../../services/database');
const { closeSystemPool } = await import('../../../../services/systemDb');
const { clearHostOrgCache } = await import('../../../../services/platform/access');

const ROOT = 'platform.test';
const mark = tag();
const PASSWORD = 'CorrectHorse1!';
const ORG_A = '00000000-0000-4000-8000-0000000062d1';
const ORG_B = '00000000-0000-4000-8000-0000000062d2';
const ORG_C = '00000000-0000-4000-8000-0000000062d3';
const slug = { [ORG_A]: `a${mark}`, [ORG_B]: `b${mark}`, [ORG_C]: `c${mark}` } as Record<string, string>;
const hostOf = (orgId: string) => `${slug[orgId]}-stewardpos.app.${ROOT}`;
const original = { ...config.platform };
const email = `${mark}-volunteer@example.com`;

let h: Harness;
let identityId: string;
const userIn: Record<string, string> = {};

const login = (orgId: string) => request(app).post('/api/auth/login').set('Host', hostOf(orgId)).send({ email, password: PASSWORD });
const asIn = (orgId: string, token: string) => ({ Host: hostOf(orgId), Authorization: `Bearer ${token}` });
const signedIn = async (orgId: string) => String((await login(orgId)).body.data.token);
const tokenOf = (url: string) => url.split('#token=')[1];
const handoffOnB = (token: string, host = hostOf(ORG_B)) => request(app).post('/api/auth/handoff').set('Host', host).send({ token });
const issueToB = async (token: string) => {
  const res = await request(app).post('/api/auth/switch').set(asIn(ORG_A, token)).send({ orgId: ORG_B });
  expect(res.status).toBe(200);
  return tokenOf(res.body.data.url);
};

beforeAll(async () => {
  h = await connect();
  Object.assign(config.platform, { rootDomain: ROOT });
  const hash = bcrypt.hashSync(PASSWORD, 4);
  identityId = String((await h.query('INSERT INTO identities (email, password_hash) VALUES ($1, $2) RETURNING id', [email, hash])).rows[0].id);
  for (const orgId of [ORG_A, ORG_B, ORG_C]) {
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)', [orgId, `Org ${slug[orgId]}`, slug[orgId]]);
    await h.query("INSERT INTO products (org_id, name, base_price_cents, category, description) VALUES ($1, $2, 100, 'c', $3)", [orgId, `${mark}-product-${slug[orgId]}`, mark]);
    // Org C has the person's address on a row that is not linked: it must never appear in their list.
    const isLinked = orgId !== ORG_C;
    const role = await h.query("INSERT INTO roles (org_id, name, system_role, permissions) VALUES ($1, 'Administrator', 'admin', '{}') RETURNING id", [orgId]);
    const user = await h.query(
      "INSERT INTO users (org_id, email, password_hash, name, status, identity_id) VALUES ($1, $2, $3, 'Volunteer', 'active', $4) RETURNING id",
      [orgId, isLinked ? email : `${mark}-other@example.com`, hash, isLinked ? identityId : null]
    );
    await h.query('INSERT INTO user_roles (org_id, user_id, role_id) VALUES ($1, $2, $3)', [orgId, user.rows[0].id, role.rows[0].id]);
    userIn[orgId] = String(user.rows[0].id);
  }
}, 30_000);

afterEach(() => clearHostOrgCache());

afterAll(async () => {
  const orgs = [ORG_A, ORG_B, ORG_C];
  for (const table of ['session_handoffs', 'audit_logs', 'user_roles', 'products', 'users', 'roles']) {
    await h.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [orgs]);
  }
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [orgs]);
  await h.query('DELETE FROM identities WHERE id = $1', [identityId]);
  Object.assign(config.platform, original);
  if (savedLoginLimit === undefined) delete process.env.RATE_LIMIT_MAX_LOGIN_ATTEMPTS;
  else process.env.RATE_LIMIT_MAX_LOGIN_ATTEMPTS = savedLoginLimit;
  await closeSystemPool();
  await Promise.all([h.close(), db.close()]);
});

describe('GET /api/auth/orgs', () => {
  it('lists only the identity\'s active linked orgs', async () => {
    const res = await request(app).get('/api/auth/orgs').set(asIn(ORG_A, await signedIn(ORG_A)));

    expect(res.status).toBe(200);
    expect((res.body.data as { orgId: string }[]).map((o) => o.orgId).sort()).toEqual([ORG_A, ORG_B]);
    expect((res.body.data as { orgId: string; current: boolean }[]).find((o) => o.current)?.orgId).toBe(ORG_A);
  });
});

describe('switching', () => {
  it('moves to the other org through a hand-off, and every read is then that org\'s', async () => {
    const tokenA = await signedIn(ORG_A);
    const code = await issueToB(tokenA);

    const redeemed = await handoffOnB(code);
    expect(redeemed.status).toBe(200);
    const tokenB = String(redeemed.body.data.token);

    const names = async (orgId: string, token: string) =>
      ((await request(app).get(`/api/products?q=${mark}`).set(asIn(orgId, token))).body.data as { name: string }[]).map((p) => p.name);
    expect(await names(ORG_B, tokenB)).toEqual([`${mark}-product-${slug[ORG_B]}`]);
    expect(await names(ORG_A, tokenA)).toEqual([`${mark}-product-${slug[ORG_A]}`]);
  });

  it('stores only the hash of the code, for the person and org it was issued for', async () => {
    const code = await issueToB(await signedIn(ORG_A));
    const { rows } = await h.query('SELECT * FROM session_handoffs WHERE org_id = $1 AND user_id = $2 AND used_at IS NULL', [ORG_B, userIn[ORG_B]]);

    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain(code);
    expect(rows.every((r) => r.identity_id === identityId)).toBe(true);
  });

  it('refuses a switch to an org the identity is not active in', async () => {
    const tokenA = await signedIn(ORG_A);
    const res = await request(app).post('/api/auth/switch').set(asIn(ORG_A, tokenA)).send({ orgId: ORG_C });
    expect(res.status).toBe(404);
  });

  it('refuses a session whose version is stale', async () => {
    const tokenA = await signedIn(ORG_A);
    await h.query('UPDATE identities SET session_version = session_version + 1 WHERE id = $1', [identityId]);

    expect((await request(app).post('/api/auth/switch').set(asIn(ORG_A, tokenA)).send({ orgId: ORG_B })).status).toBe(401);
    expect((await request(app).get('/api/auth/orgs').set(asIn(ORG_A, tokenA))).status).toBe(401);
  });
});

describe('hand-off codes', () => {
  it('work once', async () => {
    const code = await issueToB(await signedIn(ORG_A));
    expect((await handoffOnB(code)).status).toBe(200);
    expect((await handoffOnB(code)).status).toBe(400);
  });

  it('expire', async () => {
    const code = await issueToB(await signedIn(ORG_A));
    await h.query("UPDATE session_handoffs SET expires_at = NOW() - INTERVAL '1 second' WHERE org_id = $1", [ORG_B]);
    expect((await handoffOnB(code)).status).toBe(400);
  });

  it('are refused on any other org\'s host, and not spent by the refusal', async () => {
    const code = await issueToB(await signedIn(ORG_A));
    expect((await handoffOnB(code, hostOf(ORG_A))).status).toBe(401);
    expect((await handoffOnB(code, hostOf(ORG_C))).status).toBe(401);
    expect((await handoffOnB(code)).status).toBe(200);
  });

  it('fail if the row was deactivated between issue and redemption', async () => {
    const code = await issueToB(await signedIn(ORG_A));
    await h.query("UPDATE users SET status = 'inactive' WHERE id = $1", [userIn[ORG_B]]);
    expect((await handoffOnB(code)).status).toBe(400);
    await h.query("UPDATE users SET status = 'active' WHERE id = $1", [userIn[ORG_B]]);
  });

  it('are void once a password change, reset or lockout moves the session version', async () => {
    const code = await issueToB(await signedIn(ORG_A));
    await h.query('UPDATE identities SET session_version = session_version + 1 WHERE id = $1', [identityId]);
    expect((await handoffOnB(code)).status).toBe(400);
  });

  it('mint a session at the identity\'s current version that works on the target host', async () => {
    const redeemed = await handoffOnB(await issueToB(await signedIn(ORG_A)));
    expect(redeemed.status).toBe(200);
    expect((await request(app).get('/api/auth/session').set(asIn(ORG_B, String(redeemed.body.data.token)))).status).toBe(200);
  });
});

describe('host check', () => {
  it('refuses a token for org A on org B\'s host', async () => {
    const tokenA = await signedIn(ORG_A);
    expect((await request(app).get('/api/auth/session').set(asIn(ORG_B, tokenA))).status).toBe(401);
  });
});

describe('removing a membership', () => {
  it('ends access to that org only', async () => {
    const tokenA = await signedIn(ORG_A);
    const tokenB = String((await handoffOnB(await issueToB(tokenA))).body.data.token);
    expect((await request(app).get('/api/auth/session').set(asIn(ORG_B, tokenB))).status).toBe(200);

    await h.query("UPDATE users SET status = 'inactive' WHERE id = $1", [userIn[ORG_B]]);

    expect((await request(app).get('/api/auth/session').set(asIn(ORG_B, tokenB))).status).toBe(401);
    expect((await request(app).get('/api/auth/session').set(asIn(ORG_A, tokenA))).status).toBe(200);
    const orgs = await request(app).get('/api/auth/orgs').set(asIn(ORG_A, tokenA));
    expect((orgs.body.data as { orgId: string }[]).map((o) => o.orgId)).toEqual([ORG_A]);
    expect((await request(app).post('/api/auth/switch').set(asIn(ORG_A, tokenA)).send({ orgId: ORG_B })).status).toBe(404);
  });
});
