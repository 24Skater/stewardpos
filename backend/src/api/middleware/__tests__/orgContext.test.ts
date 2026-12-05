import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { identityStoreOver } from '../../routes/__tests__/identityStoreMock';

/**
 * Tenant context on a request.
 *
 * Nothing scopes queries by it yet — see docs/guides/multi-tenant.md for why
 * the column and the filtering land separately. What matters now is that
 * `req.orgId` is always populated, so the code that eventually reads it never
 * has to decide what an absent tenant means.
 */
const getUserByEmail = vi.fn();
const getAllProducts = vi.fn();
const updateUserLastLogin = vi.fn();
// Lockout bookkeeping (services/passwordLockout.ts). Every login test needs
// these on the mock: the login route calls one of them on every attempt, and a
// mock without them fails as a 500 rather than as the 401 the test is about.
const recordPasswordFailure = vi.fn().mockResolvedValue(undefined);
const resetPasswordFailures = vi.fn().mockResolvedValue(undefined);

const createAuditLog = vi.fn();
const identityStore = identityStoreOver((email) => getUserByEmail(email));

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail,
      identityStore: () => identityStore,
      getAllProducts,
      updateUserLastLogin,
      createAuditLog,
      recordPasswordFailure,
      resetPasswordFailures,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { DEFAULT_ORG_ID } = await import('../auth');
const { default: app } = await import('../../../app');

const OTHER_ORG = '11111111-1111-1111-1111-111111111111';

function token(claims: Record<string, unknown> = {}) {
  return jwt.sign(
    { id: 'u1', email: 'admin@example.com', roleIds: ['r1'], ...claims },
    config.jwt.secret,
    { expiresIn: '1h' }
  );
}

function user(overrides: Record<string, unknown> = {}) {
  return {
    id: 'u1',
    email: 'admin@example.com',
    status: 'active',
    orgId: '00000000-0000-0000-0000-000000000001',
    roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Admin', systemRole: 'admin', permissions: {} }],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue(user());
  getAllProducts.mockImplementation(async () => ({ products: [], total: 0 }));
  updateUserLastLogin.mockResolvedValue(undefined);
  createAuditLog.mockResolvedValue({});
});

/**
 * What `authenticate` put on the request, observed rather than asserted about.
 *
 * `POST /api/auth/refresh` runs `authenticate` and then signs `req.orgId` into
 * the token it returns, so decoding that token reports the actual value the
 * middleware resolved.
 */
async function resolvedOrgId(bearer: string): Promise<string | undefined> {
  const response = await request(app)
    .post('/api/auth/refresh')
    .set('Authorization', `Bearer ${bearer}`);

  expect(response.status).toBe(200);
  return (jwt.decode(response.body.data.token) as { orgId?: string }).orgId;
}

describe('req.orgId', () => {
  it('refuses a user that has none', async () => {
    // org_id is NOT NULL in Postgres, and SQLite's mapper supplies the default, so none is a bug.
    getUserByEmail.mockResolvedValue(user({ orgId: null }));

    const response = await request(app).post('/api/auth/refresh').set('Authorization', `Bearer ${token()}`);

    expect(response.status).toBe(401);
  });

  it('accepts a token minted before orgs existed', async () => {
    // No `orgId` claim at all — these are live in the wild until they expire.
    expect(await resolvedOrgId(token())).toBe(DEFAULT_ORG_ID);
  });

  it('uses the token claim, which the stored org must match', async () => {
    getUserByEmail.mockResolvedValue(user({ orgId: OTHER_ORG }));

    expect(await resolvedOrgId(token({ orgId: OTHER_ORG }))).toBe(OTHER_ORG);
  });

  it('refuses a token whose org the user has since left', async () => {
    // The org is chosen from the token before the user is read in it, so a user
    // moved between orgs signs in again rather than acting in the old one.
    getUserByEmail.mockResolvedValue(user({ orgId: OTHER_ORG }));

    const response = await request(app)
      .post('/api/auth/refresh')
      .set('Authorization', `Bearer ${token({ orgId: DEFAULT_ORG_ID })}`);

    expect(response.status).toBe(401);
  });
});

describe('POST /api/auth/login', () => {
  it('carries the org into the token', async () => {
    const { default: bcrypt } = await import('bcryptjs');
    getUserByEmail.mockResolvedValue(
      user({ identityId: 'identity-1', passwordHash: await bcrypt.hash('DemoPass!1', 4), orgId: OTHER_ORG })
    );

    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@example.com', password: 'DemoPass!1' });

    expect(response.status).toBe(200);
    const claims = jwt.decode(response.body.data.token) as { orgId?: string };
    expect(claims.orgId).toBe(OTHER_ORG);
  });

  it('defaults the claim when the user has no org', async () => {
    const { default: bcrypt } = await import('bcryptjs');
    getUserByEmail.mockResolvedValue(
      user({ identityId: 'identity-1', passwordHash: await bcrypt.hash('DemoPass!1', 4), orgId: null })
    );

    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@example.com', password: 'DemoPass!1' });

    const claims = jwt.decode(response.body.data.token) as { orgId?: string };
    expect(claims.orgId).toBe(DEFAULT_ORG_ID);
  });
});
