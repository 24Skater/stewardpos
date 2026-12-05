import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

/**
 * The per-identity session version (T-62 owner decision 5). A password change, reset or lockout bumps
 * `identities.session_version`; a session minted under an older version is refused on the next request.
 * The identity store is a small stateful fake, so the whole sign-in, change and reuse flow runs through
 * the real routes and middleware.
 */
const ORG = '00000000-0000-0000-0000-000000000001';
const OLD_PASSWORD = 'correct-horse-battery-staple';
const NEW_PASSWORD = 'a-brand-new-passphrase-77';

const identity = { id: 'identity-1', hash: '', version: 0, mustChange: false, failed: 0 };
const getUserByEmail = vi.fn();
const updateUser = vi.fn();
const createAuditLog = vi.fn();
const store = {
  findLoginIdentity: vi.fn(async () => ({
    id: identity.id,
    email: 'admin@example.com',
    passwordHash: identity.hash,
    passwordFailedCount: identity.failed,
    passwordLockedUntil: null,
    mustChangePassword: identity.mustChange,
    sessionVersion: identity.version,
    memberships: [{ orgId: ORG, userId: 'u1' }],
    inactiveMemberships: [],
  })),
  recordPasswordFailure: vi.fn(),
  clearPasswordFailures: vi.fn(),
  setPassword: vi.fn((_id: string, hash: string) => {
    identity.hash = hash;
    identity.version += 1;
    identity.mustChange = false;
  }),
  authState: vi.fn(async () => ({ sessionVersion: identity.version, mustChangePassword: identity.mustChange })),
};

vi.mock('../../../services/database', () => ({
  default: { getAdapter: () => ({ getUserByEmail, updateUser, updateUserLastLogin: vi.fn(), createAuditLog, identityStore: () => store }) },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const user = (extra: Record<string, unknown> = {}) => ({
  id: 'u1',
  identityId: 'identity-1',
  email: 'admin@example.com',
  name: 'Admin',
  status: 'active',
  orgId: ORG,
  roleIds: ['r1'],
  roles: [{ id: 'r1', name: 'Admin', systemRole: 'admin', permissions: {} }],
  ...extra,
});

const signIn = () => request(app).post('/api/auth/login').send({ email: 'admin@example.com', password: OLD_PASSWORD });
const session = (token: string) => request(app).get('/api/auth/session').set('Authorization', `Bearer ${token}`);

beforeEach(async () => {
  vi.clearAllMocks();
  Object.assign(identity, { hash: await bcrypt.hash(OLD_PASSWORD, 4), version: 0, mustChange: false, failed: 0 });
  getUserByEmail.mockResolvedValue(user());
  updateUser.mockResolvedValue({});
});

describe('session version', () => {
  it('signs in on the identity, and the token carries its version', async () => {
    identity.version = 3;

    const response = await signIn();

    expect(response.status).toBe(200);
    expect((jwt.decode(response.body.data.token) as { sv?: number }).sv).toBe(3);
    expect((await session(response.body.data.token)).status).toBe(200);
    expect(store.clearPasswordFailures).toHaveBeenCalledWith('identity-1');
  });

  it('ends every older session when the password changes, and hands the changer a current one', async () => {
    const oldToken = (await signIn()).body.data.token as string;

    const change = await request(app)
      .post('/api/auth/password')
      .set('Authorization', `Bearer ${oldToken}`)
      .send({ currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD });

    expect(change.status).toBe(200);
    expect(store.setPassword).toHaveBeenCalledWith('identity-1', expect.stringMatching(/^\$2[aby]\$/));
    expect((await session(oldToken)).status).toBe(401);
    expect((await session(change.body.data.token)).status).toBe(200);
    // The old password no longer signs in; the new one does.
    expect((await signIn()).status).toBe(401);
    expect(
      (await request(app).post('/api/auth/login').send({ email: 'admin@example.com', password: NEW_PASSWORD })).status
    ).toBe(200);
  });

  it('refuses a token minted before versions existed once the version has moved', async () => {
    const legacy = jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'], orgId: ORG }, config.jwt.secret, { expiresIn: '1h' });

    expect((await session(legacy)).status).toBe(200);
    identity.version = 1;
    expect((await session(legacy)).status).toBe(401);
  });

  it('reads the forced-change flag from the identity', async () => {
    const token = (await signIn()).body.data.token as string;
    identity.mustChange = true;

    const response = await request(app).get('/api/admin/users').set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  it('locks the identity on the last allowed failure and audits it in the host org', async () => {
    identity.failed = config.security.passwordMaxFailures - 1;

    const response = await request(app).post('/api/auth/login').send({ email: 'admin@example.com', password: 'wrong-password' });

    expect(response.status).toBe(401);
    expect(store.recordPasswordFailure).toHaveBeenCalledWith('identity-1', config.security.passwordMaxFailures, expect.any(Number));
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'u1', after: expect.objectContaining({ reason: 'password_lockout' }) })
    );
  });

  it("refuses an admin's assumed register session minted before a password change", async () => {
    const assumed = jwt.sign(
      { id: 'u1', email: 'admin@example.com', roleIds: ['r1'], orgId: ORG, sv: 0, shiftId: 's1', registerId: 'reg1', assumed: true },
      config.jwt.secret,
      { expiresIn: '1h' }
    );
    identity.version = 1;

    expect((await session(assumed)).status).toBe(401);
  });

  it('still forces the password change on an unlinked row that carries the flag', async () => {
    getUserByEmail.mockResolvedValue(user({ identityId: null, mustChangePassword: true }));
    const token = jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'], orgId: ORG }, config.jwt.secret, { expiresIn: '1h' });

    const response = await request(app).get('/api/admin/users').set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  it('refuses a password change for a row with no identity, without touching any password', async () => {
    getUserByEmail.mockResolvedValue(user({ identityId: null }));
    const token = jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'], orgId: ORG }, config.jwt.secret, { expiresIn: '1h' });

    const response = await request(app)
      .post('/api/auth/password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD });

    expect(response.status).toBe(401);
    expect(store.setPassword).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('skips the check for an unlinked local account', async () => {
    getUserByEmail.mockResolvedValue(user({ identityId: null }));
    const token = jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'], orgId: ORG, sv: 9 }, config.jwt.secret, { expiresIn: '1h' });

    expect((await session(token)).status).toBe(200);
    expect(store.authState).not.toHaveBeenCalled();
  });
});
