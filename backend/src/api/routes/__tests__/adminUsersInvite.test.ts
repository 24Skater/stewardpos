import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';

/**
 * Adding people on a hosted org is by invite (T-62c): no password from the admin, an unlinked row, a mailed
 * link that is never returned, and one answer whether or not the address already has a sign-in.
 *
 * User and role management (the header below is shared with adminUsersRoles.test.ts).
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

let hosted = true;
vi.mock('../../../services/platform/domain', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/platform/domain')>()),
  isHosted: () => hosted,
}));
const inviteUser = vi.fn();
vi.mock('../../../services/userInvites', () => ({ inviteUser }));
vi.mock('../../../services/orgContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/orgContext')>()),
  currentOrgId: () => '00000000-0000-0000-0000-000000000001',
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const PERSON = { id: 'u2', name: 'Cashier', email: 'cashier@example.com' };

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


const NEW = { name: 'Cashier', email: 'Cashier@Example.com', roleIds: ['r1'] };

beforeEach(() => {
  hosted = true;
  inviteUser.mockReset().mockResolvedValue(true);
  getUserByEmail.mockImplementation(async (email: string) =>
    email === 'admin@example.com' ? actor({ users: { read: true, write: true, delete: true }, settings: { read: true } }) : null
  );
  createUser.mockResolvedValue({ id: 'u9', email: 'cashier@example.com', name: 'Cashier', status: 'active', roleIds: ['r1'] });
});

describe('POST /api/admin/users on a hosted org', () => {
  it('creates an unlinked row with a placeholder hash and invites it, without ever returning the link', async () => {
    const res = await request(app).post('/api/admin/users').set(auth()).send(NEW);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ success: true, data: { id: 'u9', inviteSent: true }, inviteSent: true });
    const created = createUser.mock.calls[0][0];
    expect(created.email).toBe('cashier@example.com');
    expect(created.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(inviteUser).toHaveBeenCalledWith('00000000-0000-0000-0000-000000000001', 'u9', 'cashier@example.com');
    expect(JSON.stringify(res.body)).not.toMatch(/token|accept-invite/);
    expect(identityStore.ensureForUser).not.toHaveBeenCalled();
  });

  it('ignores a password the admin sends, rather than setting it for someone else', async () => {
    await request(app).post('/api/admin/users').set(auth()).send({ ...NEW, password: 'CorrectHorse1' });

    const hash = createUser.mock.calls[0][0].passwordHash;
    expect(await bcrypt.compare('CorrectHorse1', hash)).toBe(false);
  });

  it('answers the same whether or not the invite mail went out', async () => {
    inviteUser.mockResolvedValue(false);
    const res = await request(app).post('/api/admin/users').set(auth()).send(NEW);

    expect(res.status).toBe(201);
    expect(res.body.data.inviteSent).toBe(false);
    expect(Object.keys(res.body).sort()).toEqual(['data', 'inviteSent', 'success']);
  });

  it('refuses an address already in this org', async () => {
    getUserByEmail.mockImplementation(async (email: string) =>
      email === 'admin@example.com' ? actor({ users: { read: true, write: true, delete: true }, settings: { read: true } }) : { id: 'u2' }
    );

    expect((await request(app).post('/api/admin/users').set(auth()).send(NEW)).status).toBe(409);
    expect(createUser).not.toHaveBeenCalled();
  });

  it('removes the row when the invite cannot be issued', async () => {
    inviteUser.mockRejectedValue(new Error('db down'));

    expect((await request(app).post('/api/admin/users').set(auth()).send(NEW)).status).toBe(500);
    expect(deleteUser).toHaveBeenCalledWith('u9');
  });

  it('refuses to set a password for a person who has not accepted yet', async () => {
    getUserById.mockResolvedValue({ id: 'u9', identityId: null, email: 'cashier@example.com', name: 'Cashier' });

    const res = await request(app).put('/api/admin/users/u9').set(auth()).send({ password: 'cashier-summer-2026-x' });

    expect(res.status).toBe(409);
    expect(updateUser).not.toHaveBeenCalled();
  });
});

describe('POST /api/admin/users standalone', () => {
  it('still needs a password', async () => {
    hosted = false;

    const res = await request(app).post('/api/admin/users').set(auth()).send(NEW);

    expect(res.status).toBe(400);
    expect(inviteUser).not.toHaveBeenCalled();
  });
});

describe('POST /api/admin/users/:id/invite', () => {
  const PENDING = { id: 'u9', identityId: null, email: 'cashier@example.com', name: 'Cashier', status: 'active' };
  const send = (id = 'u9') => request(app).post(`/api/admin/users/${id}/invite`).set(auth()).send({});

  beforeEach(() => {
    getUserById.mockResolvedValue(PENDING);
  });

  it('sends a fresh invite to a pending person and never returns the link', async () => {
    const res = await send();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, inviteSent: true, data: { inviteSent: true } });
    expect(inviteUser).toHaveBeenCalledWith('00000000-0000-0000-0000-000000000001', 'u9', 'cashier@example.com');
    expect(JSON.stringify(res.body)).not.toMatch(/token|accept-invite/);
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ entity: 'user', entityId: 'u9', after: { inviteResent: true, inviteSent: true } }));
  });

  it('reports inviteSent false when the mail did not go out', async () => {
    inviteUser.mockResolvedValue(false);

    const res = await send();

    expect(res.status).toBe(200);
    expect(res.body.inviteSent).toBe(false);
    expect(res.body.data).toEqual({ inviteSent: false });
  });

  it('refuses on a standalone install', async () => {
    hosted = false;

    expect((await send()).status).toBe(409);
    expect(inviteUser).not.toHaveBeenCalled();
  });

  it('refuses someone who has already accepted', async () => {
    getUserById.mockResolvedValue({ ...PENDING, identityId: 'identity-9' });

    expect((await send()).status).toBe(409);
    expect(inviteUser).not.toHaveBeenCalled();
  });

  it('answers 404 for a row that is not in this organization', async () => {
    getUserById.mockResolvedValue(null);

    expect((await send('other-org-user')).status).toBe(404);
    expect(inviteUser).not.toHaveBeenCalled();
  });

  it('refuses a deactivated row', async () => {
    getUserById.mockResolvedValue({ ...PENDING, status: 'inactive' });

    expect((await send()).status).toBe(409);
    expect(inviteUser).not.toHaveBeenCalled();
  });

  it('needs the permission that adding a user needs', async () => {
    getUserByEmail.mockImplementation(async (email: string) =>
      email === 'admin@example.com' ? actor({ users: { read: true, write: false, delete: false } }) : null
    );

    expect((await send()).status).toBe(403);
    expect(inviteUser).not.toHaveBeenCalled();
  });

  it('passes on a failure to issue the invite', async () => {
    inviteUser.mockRejectedValue(new Error('db down'));

    expect((await send()).status).toBe(500);
    expect(deleteUser).not.toHaveBeenCalled();
  });
});

describe('GET /api/admin/users and pending invites', () => {
  it('flags a hosted row with no identity as pending, without exposing identity ids', async () => {
    getAllUsers.mockResolvedValue([{ id: 'u9', identityId: null }, { id: 'u2', identityId: 'identity-2' }]);
    identityStore.lockouts.mockResolvedValue(new Map());

    const res = await request(app).get('/api/admin/users').set(auth());

    expect(res.body.data).toEqual([{ id: 'u9', invitePending: true }, { id: 'u2', invitePending: false }]);
  });

  it('never flags anyone on a standalone install', async () => {
    hosted = false;
    getAllUsers.mockResolvedValue([{ id: 'u9', identityId: null }]);
    identityStore.lockouts.mockResolvedValue(new Map());

    const res = await request(app).get('/api/admin/users').set(auth());

    expect(res.body.data).toEqual([{ id: 'u9', invitePending: false }]);
  });
});
