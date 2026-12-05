import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';

/**
 * User and role management.
 *
 * This is who can do what in the store. Two properties matter most: a password
 * is hashed before it reaches the adapter, and permissions are validated as a
 * complete shape rather than accepted piecemeal — a role saved with a missing
 * resource would read as denied everywhere and lock someone out of a job they
 * are supposed to be able to do.
 */
const getUserByEmail = vi.fn();
const getAllUsers = vi.fn();
const createUser = vi.fn();
const updateUser = vi.fn();
const deleteUser = vi.fn();
const getAllRoles = vi.fn();
const createRole = vi.fn();
const updateRole = vi.fn();
const deleteRole = vi.fn();
const getAuditLogs = vi.fn();
const createAuditLog = vi.fn();
const getUserById = vi.fn();
const getOrgPolicy = vi.fn();
const getActiveUsersWithPin = vi.fn();
const setUserPin = vi.fn();
// Sign-in reads the identity (T-62b); on SQLite the adapter's identity store holds it.
const identityStore = {
  ensureForUser: vi.fn(),
  setPassword: vi.fn(),
  clearPasswordFailures: vi.fn(),
  lockouts: vi.fn(),
};

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail,
      identityStore: () => identityStore,
      getAllUsers,
      createUser,
      updateUser,
      deleteUser,
      getAllRoles,
      createRole,
      updateRole,
      deleteRole,
      getAuditLogs,
      createAuditLog,
      getUserById,
      getOrgPolicy,
      getActiveUsersWithPin,
      setUserPin,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const PERSON = { id: 'u2', name: 'Cashier', email: 'cashier@example.com' };

/**
 * Every resource, since the schema requires the complete shape.
 *
 * Derived from `PERMISSION_RESOURCES` rather than listed by hand. A hand-written
 * copy is exactly what drifted before — the role-creation schema once omitted
 * `orders`, `returns` and `discounts`, so a cashier role saved through the admin
 * UI silently could not take orders. Spelling the list out here would reintroduce
 * that: adding a resource would fail this test for the wrong reason, and the
 * obvious fix would be to paste the new name in rather than notice the fixture
 * had gone stale.
 */
const { PERMISSION_RESOURCES } = await import('../../middleware/authorize');

const FULL_PERMISSIONS = Object.fromEntries(
  PERMISSION_RESOURCES.map((resource) => [resource, { read: true, write: false, delete: false }])
);

function token(): string {
  return jwt.sign({ id: 'u1', email: 'admin@example.com', roleIds: ['r1'] }, config.jwt.secret, {
    expiresIn: '1h',
  });
}

function actor(permissions: Record<string, unknown>) {
  return {
    id: 'u1',
    email: 'admin@example.com',
    status: 'active',
    orgId: '00000000-0000-0000-0000-000000000001',
    roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Manager', systemRole: 'standard', permissions }],
  };
}

const auth = () => ({ Authorization: `Bearer ${token()}` });

beforeEach(() => {
  vi.clearAllMocks();
  // Audit lives behind `settings.read`, not `users.read`, so the default actor
  // needs both to exercise everything in this file.
  getUserByEmail.mockResolvedValue(
    actor({ users: { read: true, write: true, delete: true }, settings: { read: true } })
  );
  getAllUsers.mockResolvedValue([PERSON]);
  createUser.mockResolvedValue(PERSON);
  updateUser.mockResolvedValue(PERSON);
  deleteUser.mockResolvedValue(true);
  getAllRoles.mockResolvedValue([{ id: 'r1', name: 'Manager' }]);
  createRole.mockResolvedValue({ id: 'r2', name: 'Bench' });
  updateRole.mockResolvedValue({ id: 'r1', name: 'Renamed' });
  deleteRole.mockResolvedValue(true);
  getAuditLogs.mockResolvedValue({ logs: [{ id: 'a1', action: 'create' }], total: 1 });
  createAuditLog.mockResolvedValue({});
  getUserById.mockResolvedValue({ id: 'u2', identityId: 'identity-2', email: PERSON.email, name: PERSON.name });
  identityStore.ensureForUser.mockReset().mockResolvedValue('identity-2');
  identityStore.setPassword.mockReset();
  getOrgPolicy.mockResolvedValue({ maxRegisters: null, pinLength: 6 });
  getActiveUsersWithPin.mockResolvedValue([]);
  setUserPin.mockResolvedValue({ id: 'u2', email: PERSON.email, name: PERSON.name });
});

describe('POST /api/admin/users', () => {
  const body = {
    name: 'Cashier',
    email: 'cashier@example.com',
    password: 'CorrectHorse1',
    roleIds: ['r1'],
  };

  it('creates one', async () => {
    expect((await request(app).post('/api/admin/users').set(auth()).send(body)).status).toBe(201);
  });

  it('links the new user to an identity, and discards the row when the address is taken', async () => {
    await request(app).post('/api/admin/users').set(auth()).send(body);
    expect(identityStore.ensureForUser).toHaveBeenCalledWith('u2');

    identityStore.ensureForUser.mockResolvedValue(null);
    const response = await request(app).post('/api/admin/users').set(auth()).send(body);

    expect(response.status).toBe(409);
    expect(deleteUser).toHaveBeenCalledWith('u2');
  });

  it('hashes the password and never passes the plaintext on', async () => {
    await request(app).post('/api/admin/users').set(auth()).send(body);

    const stored = createUser.mock.calls[0][0];
    expect(stored.password).toBeUndefined();
    expect(stored.passwordHash).not.toBe(body.password);
    expect(await bcrypt.compare(body.password, String(stored.passwordHash))).toBe(true);
  });

  it('never echoes the password back', async () => {
    const response = await request(app).post('/api/admin/users').set(auth()).send(body);

    expect(JSON.stringify(response.body)).not.toContain(body.password);
  });

  it('rejects a short password', async () => {
    const response = await request(app)
      .post('/api/admin/users')
      .set(auth())
      .send({ ...body, password: 'short' });

    expect(response.status).toBe(400);
    expect(createUser).not.toHaveBeenCalled();
  });

  it('rejects a password that used to pass the old six-character floor', async () => {
    // The rule this replaced accepted `abc123`. Named explicitly so the
    // loosening would have to be deliberate.
    const response = await request(app)
      .post('/api/admin/users')
      .set(auth())
      .send({ ...body, password: 'abc123' });

    expect(response.status).toBe(400);
    expect(createUser).not.toHaveBeenCalled();
  });

  it('rejects a password containing the new account own email', async () => {
    const response = await request(app)
      .post('/api/admin/users')
      .set(auth())
      .send({ ...body, email: 'ada@example.com', password: 'ada-in-the-office' });

    expect(response.status).toBe(400);
    expect(createUser).not.toHaveBeenCalled();
  });

  it('rejects a malformed email', async () => {
    expect(
      (await request(app).post('/api/admin/users').set(auth()).send({ ...body, email: 'nope' })).status
    ).toBe(400);
  });

  it('refuses an account with no role at all', async () => {
    // A user with no roles can sign in and do nothing, which reads as a broken
    // account rather than a deliberate one.
    const response = await request(app)
      .post('/api/admin/users')
      .set(auth())
      .send({ ...body, roleIds: [] });

    expect(response.status).toBe(400);
  });

  it('needs users.write', async () => {
    getUserByEmail.mockResolvedValue(actor({ users: { read: true, write: false } }));

    expect((await request(app).post('/api/admin/users').set(auth()).send(body)).status).toBe(403);
  });
});

describe('PUT /api/admin/users/:id', () => {
  it('updates without requiring a password', async () => {
    await request(app).put('/api/admin/users/u2').set(auth()).send({ name: 'Renamed' });

    expect(updateUser).toHaveBeenCalledWith('u2', expect.objectContaining({ name: 'Renamed' }));
  });

  it('hashes a new password when one is given', async () => {
    // Twelve characters or more: `NewPassw0rd` was eleven, and stopped being
    // an acceptable password when the policy moved from six to twelve
    // (services/passwordPolicy.ts). The subject of this test is the hashing,
    // so it needs a password the route will actually accept.
    const replacement = 'RenewedPassphrase7';

    await request(app).put('/api/admin/users/u2').set(auth()).send({ password: replacement });

    const stored = updateUser.mock.calls[0][1];
    expect(await bcrypt.compare(replacement, String(stored.passwordHash))).toBe(true);
    // And on the identity, which is what sign-in reads.
    expect(identityStore.setPassword).toHaveBeenCalledWith('identity-2', stored.passwordHash);
  });

  it('refuses to change a linked user\'s sign-in email', async () => {
    const response = await request(app).put('/api/admin/users/u2').set(auth()).send({ email: 'other@example.com' });

    expect(response.status).toBe(409);
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('applies the password policy on update, not only on create', async () => {
    const response = await request(app)
      .put('/api/admin/users/u2')
      .set(auth())
      .send({ password: 'short' });

    expect(response.status).toBe(400);
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('refuses a password built from the account it protects', async () => {
    // `getUserById` returns cashier@example.com, so this contains the local
    // part of the address it is meant to protect - guessable by anyone who has
    // ever been emailed by that account.
    const response = await request(app)
      .put('/api/admin/users/u2')
      .set(auth())
      .send({ password: 'cashier-summer-2026' });

    expect(response.status).toBe(400);
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('404s for a user that does not exist', async () => {
    updateUser.mockResolvedValue(null);

    expect(
      (await request(app).put('/api/admin/users/nope').set(auth()).send({ name: 'X' })).status
    ).toBe(404);
  });
});

describe('DELETE /api/admin/users/:id', () => {
  it('deletes one', async () => {
    expect((await request(app).delete('/api/admin/users/u2').set(auth())).status).toBe(200);
  });

  it('404s when there is nothing to delete', async () => {
    deleteUser.mockResolvedValue(false);

    expect((await request(app).delete('/api/admin/users/u2').set(auth())).status).toBe(404);
  });

  it('needs users.delete, not merely write', async () => {
    getUserByEmail.mockResolvedValue(actor({ users: { read: true, write: true, delete: false } }));

    expect((await request(app).delete('/api/admin/users/u2').set(auth())).status).toBe(403);
    expect(deleteUser).not.toHaveBeenCalled();
  });
});

describe('admin lockout', () => {
  beforeEach(() => {
    getAllRoles.mockResolvedValue([{ id: 'r-admin', name: 'Admin', systemRole: 'admin' }]);
    getAllUsers.mockResolvedValue([
      { id: 'u1', status: 'active', roleIds: ['r-admin'] },
      { id: 'u2', status: 'active', roleIds: [] },
    ]);
  });

  it('refuses deactivating your own account', async () => {
    const response = await request(app).put('/api/admin/users/u1').set(auth()).send({ status: 'inactive' });

    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/deactivate your own/);
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('refuses deleting your own account', async () => {
    const response = await request(app).delete('/api/admin/users/u1').set(auth());

    expect(response.status).toBe(409);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('still lets you deactivate someone else', async () => {
    updateUser.mockResolvedValue({ id: 'u2', email: PERSON.email, name: PERSON.name });

    const response = await request(app).put('/api/admin/users/u2').set(auth()).send({ status: 'inactive' });

    expect(response.status).toBe(200);
  });
});

describe('roles', () => {
  it('lists them', async () => {
    expect((await request(app).get('/api/admin/roles').set(auth())).body.data).toHaveLength(1);
  });

  it('creates one with a complete permission set', async () => {
    const response = await request(app)
      .post('/api/admin/roles')
      .set(auth())
      .send({ name: 'Bench', permissions: FULL_PERMISSIONS });

    expect(response.status).toBe(201);
  });

  it('refuses a permission set missing a resource', async () => {
    // Accepted piecemeal, the missing resource reads as denied everywhere and
    // locks someone out of work they are supposed to be able to do — with
    // nothing on screen to say why.
    const { orders: _dropped, ...incomplete } = FULL_PERMISSIONS;

    const response = await request(app)
      .post('/api/admin/roles')
      .set(auth())
      .send({ name: 'Bench', permissions: incomplete });

    expect(response.status).toBe(400);
    expect(createRole).not.toHaveBeenCalled();
  });

  it('rejects an unknown system role', async () => {
    const response = await request(app)
      .post('/api/admin/roles')
      .set(auth())
      .send({ name: 'Bench', systemRole: 'superuser', permissions: FULL_PERMISSIONS });

    expect(response.status).toBe(400);
  });

  it('requires a name', async () => {
    expect(
      (await request(app).post('/api/admin/roles').set(auth()).send({ permissions: FULL_PERMISSIONS }))
        .status
    ).toBe(400);
  });

  it('needs users.delete to remove one', async () => {
    getUserByEmail.mockResolvedValue(actor({ users: { read: true, write: true, delete: false } }));

    expect((await request(app).delete('/api/admin/roles/r1').set(auth())).status).toBe(403);
  });
});

describe('GET /api/admin/audit', () => {
  it('returns the log', async () => {
    const response = await request(app).get('/api/admin/audit').set(auth());

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
  });

  it('is gated on settings.read, not users.read', async () => {
    getUserByEmail.mockResolvedValue(
      actor({ users: { read: true, write: true, delete: true }, settings: { read: false } })
    );

    expect((await request(app).get('/api/admin/audit').set(auth())).status).toBe(403);
  });
});

describe('override approvers', () => {
  it('can be granted the right to approve an override', async () => {
    // users.can_override is checked by the override service, so without a way
    // to set it the whole manager-override flow is unreachable: nobody would
    // ever be an approver.
    updateUser.mockResolvedValue({ id: 'u2', email: PERSON.email, name: PERSON.name });

    const response = await request(app)
      .put('/api/admin/users/u2')
      .set(auth())
      .send({ canOverride: true });

    expect(response.status).toBe(200);
    expect(updateUser).toHaveBeenCalledWith('u2', expect.objectContaining({ canOverride: true }));
  });

  it('can have it taken away again', async () => {
    updateUser.mockResolvedValue({ id: 'u2', email: PERSON.email, name: PERSON.name });

    await request(app).put('/api/admin/users/u2').set(auth()).send({ canOverride: false });

    expect(updateUser).toHaveBeenCalledWith('u2', expect.objectContaining({ canOverride: false }));
  });

  it('leaves it untouched when the caller does not mention it', async () => {
    // A rename must not quietly revoke someone's approver status.
    updateUser.mockResolvedValue({ id: 'u2', email: PERSON.email, name: 'Renamed' });

    await request(app).put('/api/admin/users/u2').set(auth()).send({ name: 'Renamed' });

    const [, payload] = updateUser.mock.calls[0];
    expect(payload).not.toHaveProperty('canOverride');
  });
});

describe('till PINs', () => {
  it('sets one and never echoes it back', async () => {
    const response = await request(app)
      .put('/api/admin/users/u2/pin')
      .set(auth())
      .send({ pin: '482197' });

    expect(response.status).toBe(200);
    // The PIN must not survive anywhere in the response, in any form.
    expect(JSON.stringify(response.body)).not.toContain('482197');
    expect(setUserPin).toHaveBeenCalled();
  });

  it('stores it only as a bcrypt hash', async () => {
    await request(app).put('/api/admin/users/u2/pin').set(auth()).send({ pin: '482197' });

    const [, payload] = setUserPin.mock.calls[0];
    expect(payload.pinHash).not.toContain('482197');
    expect(payload.pinHash).toMatch(/^\$2[aby]\$/);
  });

  it('keeps the PIN out of the audit trail', async () => {
    // The audit table is the one record an operator is meant to browse, so a
    // PIN reaching it would undo the care taken to keep it out of responses.
    await request(app).put('/api/admin/users/u2/pin').set(auth()).send({ pin: '482197' });

    expect(JSON.stringify(createAuditLog.mock.calls)).not.toContain('482197');
    expect(JSON.stringify(createAuditLog.mock.calls)).not.toMatch(/\$2[aby]\$/);
  });

  it('refuses a PIN already in use, without naming who holds it', async () => {
    const bcrypt = (await import('bcryptjs')).default;
    getActiveUsersWithPin.mockResolvedValue([
      { id: 'someone-else', name: 'Dana', pinHash: await bcrypt.hash('482197', 10) },
    ]);

    const response = await request(app)
      .put('/api/admin/users/u2/pin')
      .set(auth())
      .send({ pin: '482197' });

    expect(response.status).toBe(409);
    // Naming the holder would make this endpoint a way to discover a
    // colleague's PIN by guessing at it.
    expect(response.body.error).not.toContain('Dana');
  });

  it('refuses a PIN shorter than the store allows', async () => {
    const response = await request(app)
      .put('/api/admin/users/u2/pin')
      .set(auth())
      .send({ pin: '1234' });

    expect(response.status).toBe(400);
    expect(setUserPin).not.toHaveBeenCalled();
  });

  it('refuses a non-numeric PIN', async () => {
    const response = await request(app)
      .put('/api/admin/users/u2/pin')
      .set(auth())
      .send({ pin: 'abcdef' });

    expect(response.status).toBe(400);
    expect(setUserPin).not.toHaveBeenCalled();
  });

  it('clears one, revoking till access', async () => {
    const response = await request(app).delete('/api/admin/users/u2/pin').set(auth());

    expect(response.status).toBe(200);
    const [, payload] = setUserPin.mock.calls[0];
    expect(payload.pinHash).toBeNull();
    expect(payload.pinSetAt).toBeNull();
  });

  it('404s clearing a PIN for a user that does not exist', async () => {
    setUserPin.mockResolvedValue(null);

    const response = await request(app).delete('/api/admin/users/nobody/pin').set(auth());

    expect(response.status).toBe(404);
  });

  it('refuses both without users:write', async () => {
    getUserByEmail.mockResolvedValue(actor({ users: { read: true, write: false, delete: false } }));

    expect((await request(app).put('/api/admin/users/u2/pin').set(auth()).send({ pin: '482197' })).status).toBe(403);
    expect((await request(app).delete('/api/admin/users/u2/pin').set(auth())).status).toBe(403);
  });
});
