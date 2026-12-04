import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * Org switching (T-62d): the list, the switch and the one-time hand-off. Two orgs on two hosts, one identity
 * with a users row in each. The database is a small stateful fake of the one table the hand-off uses, with the
 * same single-use and expiry conditions as the real statements.
 */
// Many refused redemptions below: keep the per-IP failure budget out of the way.
vi.hoisted(() => {
  process.env.RATE_LIMIT_MAX_LOGIN_ATTEMPTS = '1000';
});

const ORG_A = '00000000-0000-4000-8000-0000000062a1';
const ORG_B = '00000000-0000-4000-8000-0000000062b2';
const ORG_C = '00000000-0000-4000-8000-0000000062c3';
const IDENTITY = 'ident-1';
const hostA = 'alpha-stewardpos.app.platform.test';
const hostB = 'bravo-stewardpos.app.platform.test';

const admin = [{ id: 'r1', name: 'Admin', systemRole: 'admin', permissions: {} }];
const cashier = [{ id: 'r2', name: 'Cashier', systemRole: 'standard', permissions: {} }];

type Row = { id: string; userId: string; identityId: string; sessionVersion: number; hash: string; expiresAt: number; usedAt: number | null };
const handoffs: Row[] = [];

const query = vi.fn(async (text: string, values: unknown[] = []) => {
  if (text.startsWith('DELETE FROM session_handoffs')) {
    for (let i = handoffs.length - 1; i >= 0; i--) {
      if (handoffs[i].userId === values[0] && (handoffs[i].usedAt !== null || handoffs[i].expiresAt < Date.now())) handoffs.splice(i, 1);
    }
  }
  if (text.startsWith('INSERT INTO session_handoffs')) {
    handoffs.push({
      id: `h${handoffs.length + 1}`,
      userId: String(values[0]),
      identityId: String(values[1]),
      sessionVersion: Number(values[2]),
      hash: String(values[3]),
      expiresAt: Date.now() + Number(values[4]) * 1000,
      usedAt: null,
    });
  }
  if (text.startsWith('UPDATE session_handoffs')) {
    const row = handoffs.find((h) => h.id === values[0] && h.usedAt === null && h.expiresAt > Date.now());
    if (!row) return { rows: [] };
    row.usedAt = Date.now();
    return { rows: [{ user_id: row.userId, identity_id: row.identityId, session_version: row.sessionVersion }] };
  }
  return { rows: [] };
});
vi.mock('../../../services/dbPools', () => ({
  appPoolConfig: () => ({}),
  withPool: (_cfg: unknown, fn: (pool: unknown) => unknown) => fn({ connect: async () => ({ query, release: vi.fn() }) }),
}));

type User = { id: string; email: string; name: string; status: string; orgId: string; identityId: string | null; roleIds: string[]; roles: unknown[] };
const users: Record<string, User> = {};
const { currentOrgId } = await import('../../../services/orgContext');
const getUserByEmail = vi.fn(async (email: string) => Object.values(users).find((u) => u.email === email && u.orgId === currentOrgId()) ?? null);
const getUserById = vi.fn(async (id: string) => users[id] ?? null);
const getRegisterById = vi.fn();
const createAuditLog = vi.fn();
const updateUserLastLogin = vi.fn();
vi.mock('../../../services/database', () => ({
  default: { getAdapter: () => ({ getUserByEmail, getUserById, getRegisterById, createAuditLog, updateUserLastLogin }) },
}));

let sessionVersion = 0;
let identityGone = false;
const listMembershipsForIdentity = vi.fn();
vi.mock('../../../services/systemDb', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/systemDb')>()),
  listMembershipsForIdentity,
  findHandoffByTokenHash: async (_a: unknown, hash: string) => {
    const row = handoffs.find((h) => h.hash === hash);
    return row ? { id: row.id, orgId: users[row.userId].orgId } : null;
  },
  getIdentityAuthState: async () => (identityGone ? null : { sessionVersion, mustChangePassword: false }),
  findOrgIdBySlug: async (_a: unknown, slug: string) => ({ alpha: ORG_A, bravo: ORG_B })[slug] ?? null,
}));
const checkEntitlement = vi.fn();
vi.mock('../../../services/platform/entitlements', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/platform/entitlements')>()),
  checkEntitlement,
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');
const { clearHostOrgCache } = await import('../../../services/platform/access');

const original = { ...config.platform };
const session = (claims: Record<string, unknown> = {}) =>
  jwt.sign({ id: 'ua', email: 'volunteer@example.com', roleIds: ['r1'], orgId: ORG_A, sv: 0, ...claims }, config.jwt.secret, { expiresIn: '1h' });
const asA = (t = session()) => ({ Authorization: `Bearer ${t}`, Host: hostA });
const switchTo = (orgId: string, headers = asA()) => request(app).post('/api/auth/switch').set(headers).send({ orgId });
const redeem = (token: string, host = hostB) => request(app).post('/api/auth/handoff').set('Host', host).send({ token });
const tokenOf = (url: string) => url.split('#token=')[1];

beforeEach(() => {
  handoffs.length = 0;
  query.mockClear();
  sessionVersion = 0;
  identityGone = false;
  for (const key of Object.keys(users)) delete users[key];
  users.ua = { id: 'ua', email: 'volunteer@example.com', name: 'Ada', status: 'active', orgId: ORG_A, identityId: IDENTITY, roleIds: ['r1'], roles: admin };
  users.ub = { id: 'ub', email: 'volunteer@example.com', name: 'Ada', status: 'active', orgId: ORG_B, identityId: IDENTITY, roleIds: ['r1'], roles: admin };
  listMembershipsForIdentity.mockReset().mockResolvedValue([
    { orgId: ORG_A, userId: 'ua', name: 'Alpha Church', slug: 'alpha' },
    { orgId: ORG_B, userId: 'ub', name: 'Bravo Church', slug: 'bravo' },
  ]);
  checkEntitlement.mockReset().mockResolvedValue({ allow: true, state: null });
  createAuditLog.mockReset();
  updateUserLastLogin.mockReset();
  getRegisterById.mockReset().mockResolvedValue({ id: 'reg1', status: 'active' });
  config.platform.rootDomain = 'platform.test';
  clearHostOrgCache();
});
afterEach(() => Object.assign(config.platform, original));

describe('GET /api/auth/orgs', () => {
  it('lists the identity\'s own active orgs and marks the current one, with no user ids', async () => {
    const response = await request(app).get('/api/auth/orgs').set(asA());

    expect(response.status).toBe(200);
    expect(listMembershipsForIdentity).toHaveBeenCalledWith(expect.anything(), IDENTITY);
    expect(response.body.data).toEqual([
      { orgId: ORG_A, name: 'Alpha Church', slug: 'alpha', current: true },
      { orgId: ORG_B, name: 'Bravo Church', slug: 'bravo', current: false },
    ]);
  });

  it('answers 404 on a standalone install', async () => {
    config.platform.rootDomain = undefined;
    config.platform.consoleUrl = undefined;
    expect((await request(app).get('/api/auth/orgs').set({ Authorization: `Bearer ${session()}` })).status).toBe(404);
  });

  it('answers 404 for an unlinked account, which has no identity', async () => {
    users.ua.identityId = null;
    expect((await request(app).get('/api/auth/orgs').set(asA())).status).toBe(404);
  });

  it('refuses a session whose version is stale, so a password change ends it', async () => {
    sessionVersion = 1;
    expect((await request(app).get('/api/auth/orgs').set(asA())).status).toBe(401);
  });
});

describe('POST /api/auth/switch', () => {
  it('stores only the hash and returns the other org\'s host with the code in the fragment', async () => {
    const response = await switchTo(ORG_B);

    expect(response.status).toBe(200);
    const url: string = response.body.data.url;
    expect(url).toMatch(/^https:\/\/bravo-stewardpos\.app\.platform\.test\/handoff#token=[0-9a-f]{64}$/);
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]).toMatchObject({ userId: 'ub', identityId: IDENTITY });
    expect(handoffs[0].hash).not.toBe(tokenOf(url));
    expect(JSON.stringify(query.mock.calls)).not.toContain(tokenOf(url));
    expect(handoffs[0].expiresAt - Date.now()).toBeLessThanOrEqual(60_000);
  });

  it.each([
    ['an org the identity is not active in', ORG_C],
    ['the org it is already in', ORG_A],
  ])('answers 404 for %s and issues nothing', async (_name, orgId) => {
    expect((await switchTo(orgId)).status).toBe(404);
    expect(handoffs).toHaveLength(0);
  });

  it('answers 404 when the other row is inactive, till-only, or its org is not entitled', async () => {
    users.ub.status = 'inactive';
    expect((await switchTo(ORG_B)).status).toBe(404);
    users.ub.status = 'active';
    users.ub.roles = cashier;
    expect((await switchTo(ORG_B)).status).toBe(404);
    users.ub.roles = admin;
    checkEntitlement.mockResolvedValue({ allow: false, reason: 'revoked' });
    expect((await switchTo(ORG_B)).status).toBe(404);
    users.ub.identityId = 'someone-else';
    checkEntitlement.mockResolvedValue({ allow: true, state: null });
    expect((await switchTo(ORG_B)).status).toBe(404);
    expect(handoffs).toHaveLength(0);
  });

  it('refuses a till session and a malformed org id', async () => {
    expect((await switchTo(ORG_B, asA(session({ registerId: 'reg1' })))).status).toBe(403);
    expect((await switchTo('not-a-uuid')).status).toBe(400);
  });

  it('refuses a stale session version', async () => {
    sessionVersion = 2;
    expect((await switchTo(ORG_B)).status).toBe(401);
    expect(handoffs).toHaveLength(0);
  });

  it('answers 404 on a standalone install', async () => {
    config.platform.rootDomain = undefined;
    config.platform.consoleUrl = undefined;
    expect((await switchTo(ORG_B, { Authorization: `Bearer ${session()}`, Host: 'localhost' })).status).toBe(404);
  });

  it('cleans up the person\'s spent codes when issuing a new one', async () => {
    await switchTo(ORG_B);
    handoffs[0].usedAt = Date.now();
    await switchTo(ORG_B);
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0].usedAt).toBeNull();
  });
});

describe('POST /api/auth/handoff', () => {
  const issue = async () => tokenOf((await switchTo(ORG_B)).body.data.url);

  it('signs in as the target org at the identity\'s session version, once', async () => {
    sessionVersion = 3;
    const code = tokenOf((await switchTo(ORG_B, asA(session({ sv: 3 })))).body.data.url);

    const response = await redeem(code);

    expect(response.status).toBe(200);
    expect(jwt.decode(response.body.data.token)).toMatchObject({ id: 'ub', orgId: ORG_B, sv: 3, email: 'volunteer@example.com' });
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'ub', after: { reason: 'handoff_login' } }));
    expect(JSON.stringify(createAuditLog.mock.calls)).not.toContain(ORG_A);
    expect((await redeem(code)).status).toBe(400);
  });

  it('is void once a password change, reset or lockout moves the version after it was issued', async () => {
    const code = await issue();
    sessionVersion = 1;

    expect((await redeem(code)).status).toBe(400);
  });

  it('the minted session works on the target host and is refused on the source host', async () => {
    const { body } = await redeem(await issue());
    const bearer = { Authorization: `Bearer ${body.data.token}` };

    expect((await request(app).get('/api/auth/session').set({ ...bearer, Host: hostB })).status).toBe(200);
    expect((await request(app).get('/api/auth/session').set({ ...bearer, Host: hostA })).status).toBe(401);
  });

  it('is refused on another org\'s host without spending the code', async () => {
    const code = await issue();

    expect((await redeem(code, hostA)).status).toBe(401);
    expect((await redeem(code)).status).toBe(200);
  });

  it('is refused after it expires', async () => {
    const code = await issue();
    handoffs[0].expiresAt = Date.now() - 1;
    expect((await redeem(code)).status).toBe(400);
  });

  it('is refused when the row was deactivated, unlinked, made till-only, or the org lost its subscription', async () => {
    const refusals: Array<() => void> = [
      () => (users.ub.status = 'inactive'),
      () => (users.ub.identityId = 'someone-else'),
      () => (users.ub.roles = cashier),
    ];
    for (const refuse of refusals) {
      Object.assign(users.ub, { status: 'active', identityId: IDENTITY, roles: admin });
      const code = await issue();
      refuse();
      expect((await redeem(code)).status).toBe(400);
    }
    Object.assign(users.ub, { status: 'active', identityId: IDENTITY, roles: admin });
    const code = await issue();
    checkEntitlement.mockResolvedValue({ allow: false, reason: 'revoked' });
    expect((await redeem(code)).status).toBe(400);
    expect(handoffs.at(-1)?.usedAt).toBeNull();
  });

  it('is refused when the identity has gone', async () => {
    const code = await issue();
    identityGone = true;
    expect((await redeem(code)).status).toBe(400);
  });

  it('refuses an unknown code and a malformed one the same way', async () => {
    expect((await redeem('cd'.repeat(32))).status).toBe(400);
    expect((await redeem('short')).status).toBe(400);
    expect((await request(app).post('/api/auth/handoff').set('Host', hostB).send({})).status).toBe(400);
  });
});

describe('removing a membership', () => {
  it('ends access to that org only', async () => {
    const { body } = await redeem(tokenOf((await switchTo(ORG_B)).body.data.url));
    const inB = { Authorization: `Bearer ${body.data.token}`, Host: hostB };
    expect((await request(app).get('/api/auth/session').set(inB)).status).toBe(200);

    users.ub.status = 'inactive';
    listMembershipsForIdentity.mockResolvedValue([{ orgId: ORG_A, userId: 'ua', name: 'Alpha Church', slug: 'alpha' }]);

    expect((await request(app).get('/api/auth/session').set(inB)).status).toBe(401);
    expect((await request(app).get('/api/auth/session').set(asA())).status).toBe(200);
    expect((await switchTo(ORG_B)).status).toBe(404);
  });
});
