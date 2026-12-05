import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { identityStoreOver } from './identityStoreMock';

// The auth routes reach the database through this service. Stubbing it keeps these
// as route tests — no Postgres, no SQLite native bindings, no seeded fixtures.
const getUserByEmail = vi.fn();
const updateUserLastLogin = vi.fn();
// Lockout bookkeeping (services/passwordLockout.ts). Every login test needs
// these on the mock: the login route calls one of them on every attempt, and a
// mock without them fails as a 500 rather than as the 401 the test is about.
const recordPasswordFailure = vi.fn().mockResolvedValue(undefined);
const resetPasswordFailures = vi.fn().mockResolvedValue(undefined);
const createAuditLog = vi.fn().mockResolvedValue(undefined);
const identityStore = identityStoreOver((email) => getUserByEmail(email));


vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail,
      identityStore: () => identityStore,
      updateUserLastLogin,
      recordPasswordFailure,
      resetPasswordFailures,
      createAuditLog,
    }),
  },
}));

const { default: app } = await import('../../../app');

const KNOWN_PASSWORD = 'correct-horse-battery-staple';

async function activeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    email: 'test@example.com',
    identityId: 'identity-1',
    passwordHash: await bcrypt.hash(KNOWN_PASSWORD, 4),
    name: 'Test User',
    status: 'active',
    orgId: '00000000-0000-0000-0000-000000000001',
    // Back-office role by default: this file exercises the password form
    // itself, not the till-vs-back-office split (see loginPolicy.test.ts for
    // that). A till-only or roleless user would now be correctly refused with
    // 403, which would make every "issues a token" case here fail for the
    // wrong reason.
    roleIds: ['role-admin'],
    roles: [{ id: 'role-admin', name: 'admin', systemRole: 'admin' }],
    ...overrides,
  };
}

describe('POST /api/auth/login', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getUserByEmail.mockResolvedValue(null);
  });

  it('rejects a malformed email address', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'invalid', password: 'password' });

    expect(response.status).toBe(400);
  });

  it('rejects a missing password', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'test@example.com' });

    expect(response.status).toBe(400);
  });

  it('returns 401 when no such user exists', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'test@example.com', password: 'wrong' });

    expect(response.status).toBe(401);
  });

  it('returns 401 when the password does not match', async () => {
    getUserByEmail.mockResolvedValue(await activeUser());

    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'test@example.com', password: 'not-the-password' });

    expect(response.status).toBe(401);
  });

  it('issues a token for valid credentials', async () => {
    getUserByEmail.mockResolvedValue(await activeUser());

    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'test@example.com', password: KNOWN_PASSWORD });

    expect(response.status).toBe(200);
    expect(response.body.data.token).toBeTypeOf('string');
    expect(response.body.data.user.email).toBe('test@example.com');
  });

  it('never returns the password hash to the client', async () => {
    getUserByEmail.mockResolvedValue(await activeUser());

    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'test@example.com', password: KNOWN_PASSWORD });

    expect(JSON.stringify(response.body)).not.toContain('$2');
  });

  describe('an account that is not active', () => {
    const NOT_ACTIVE = 'This account is not active. Ask an administrator to reactivate it.';

    it('tells the right password that the account is not active, with no token or last-login update', async () => {
      getUserByEmail.mockResolvedValue(await activeUser({ status: 'disabled' }));

      const response = await request(app)
        .post('/api/auth/login')
        .send({ email: 'test@example.com', password: KNOWN_PASSWORD });

      expect(response.status).toBe(403);
      expect(response.body.error).toBe(NOT_ACTIVE);
      expect(JSON.stringify(response.body)).not.toContain('token');
      expect(updateUserLastLogin).not.toHaveBeenCalled();
    });

    it('treats the right password as a success for the lockout counter', async () => {
      getUserByEmail.mockResolvedValue(await activeUser({ status: 'disabled', passwordFailedCount: 3 }));

      await request(app).post('/api/auth/login').send({ email: 'test@example.com', password: KNOWN_PASSWORD });

      expect(identityStore.clearPasswordFailures).toHaveBeenCalledWith('identity-1');
    });

    it('gives a wrong password the generic 401 and counts it toward the lockout', async () => {
      getUserByEmail.mockResolvedValue(await activeUser({ status: 'disabled' }));

      const response = await request(app)
        .post('/api/auth/login')
        .send({ email: 'test@example.com', password: 'not-the-password' });

      expect(response.status).toBe(401);
      expect(response.body.error).toBe('Invalid credentials');
      expect(identityStore.recordPasswordFailure).toHaveBeenCalledWith('identity-1', 1, null);
    });

    it('answers a missing email exactly as a wrong password on an inactive account', async () => {
      const response = await request(app)
        .post('/api/auth/login')
        .send({ email: 'nobody@example.com', password: KNOWN_PASSWORD });

      expect(response.status).toBe(401);
      expect(response.body.error).toBe('Invalid credentials');
    });

    it('still refuses with the same message if the row is deactivated between the lookup and the read', async () => {
      const user = await activeUser();
      getUserByEmail.mockResolvedValue({ ...user, status: 'disabled' });
      identityStore.findLoginIdentity.mockResolvedValueOnce({
        id: 'identity-1', email: 'test@example.com', passwordHash: user.passwordHash, passwordFailedCount: 0,
        passwordLockedUntil: null, mustChangePassword: false, sessionVersion: 0,
        memberships: [{ orgId: user.orgId, userId: 'user-1' }], inactiveMemberships: [],
      });

      const response = await request(app)
        .post('/api/auth/login')
        .send({ email: 'test@example.com', password: KNOWN_PASSWORD });

      expect(response.status).toBe(403);
      expect(response.body.error).toBe(NOT_ACTIVE);
    });
  });

  it('fails closed when the stored password hash is not a string', async () => {
    getUserByEmail.mockResolvedValue(await activeUser({ passwordHash: null }));

    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'test@example.com', password: KNOWN_PASSWORD });

    expect(response.status).toBe(401);
  });
});

describe('GET /api/auth/session', () => {
  it('returns 401 without a token', async () => {
    const response = await request(app).get('/api/auth/session');

    expect(response.status).toBe(401);
  });

  it('returns 401 with an invalid token', async () => {
    const response = await request(app)
      .get('/api/auth/session')
      .set('Authorization', 'Bearer invalid-token');

    expect(response.status).toBe(401);
  });
});
