import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';

/**
 * Time clock routes with the real services and the adapter mocked. The SQL itself (one open entry
 * per user, break and edit rows) is proven against a real SQLite in sqliteTimeClock.test.ts; here
 * the rules are: PIN identification, the feature switch, who may see whose hours, supervised edits.
 */
const REGISTER = { id: 'reg-1', orgId: '00000000-0000-0000-0000-000000000001', displayCode: 'R1', status: 'active', registerNumber: 1, idleLockSeconds: 300 };

const a = {
  getUserByEmail: vi.fn(), getSettings: vi.fn(), getActiveUsersWithPin: vi.fn(), getUserById: vi.fn(),
  recordPinFailure: vi.fn(), resetPinFailures: vi.fn(), createAuditLog: vi.fn(), getRegisterById: vi.fn(),
  getOpenShiftForRegister: vi.fn(), endRegisterShift: vi.fn(), clockInTimeEntry: vi.fn(), getOpenTimeEntry: vi.fn(),
  clockOutTimeEntry: vi.fn(), startTimeBreak: vi.fn(), endTimeBreak: vi.fn(), listTimeEntries: vi.fn(),
  getTimeEntry: vi.fn(), countOverlappingTimeEntries: vi.fn(), editTimeEntry: vi.fn(), closeStaleTimeEntries: vi.fn(),
  enqueueOutboxEvent: vi.fn(), getActiveUsersWithOverridePermission: vi.fn(), createRegisterOverride: vi.fn(),
  getRegisterOverridesByPrefix: vi.fn(), consumeRegisterOverride: vi.fn(),
};

vi.mock('../../../services/database', () => ({ default: { getAdapter: () => a } }));
// The device credential is proven in the registerEnrolment suites; here the token just names a register.
vi.mock('../../middleware/registerAuth', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireRegisterToken: (req: { tokenRegister?: unknown }, _res: unknown, next: () => void) => {
    req.tokenRegister = REGISTER;
    next();
  },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');
const { sweepStaleEntries } = await import('../../../services/timeClock');

const ENTRY_ID = '22222222-2222-4222-8222-222222222222';
const WORKER = '33333333-3333-4333-8333-333333333333';
const BOSS = '44444444-4444-4444-8444-444444444444';
const HOUR = 3_600_000;

const hash = (pin: string) => bcrypt.hashSync(pin, 4);
const worker = { id: WORKER, name: 'Wendy', status: 'active', pinHash: hash('111111'), pinFailedCount: 0, pinLockedUntil: null };
const boss = { id: BOSS, name: 'Boss', status: 'active', pinHash: hash('222222'), pinFailedCount: 0, pinLockedUntil: null, canOverride: true };

const entry = (over: Record<string, unknown> = {}) => ({
  id: ENTRY_ID, orgId: REGISTER.orgId, userId: WORKER, userName: 'Wendy', clockInAt: Date.now() - 4 * HOUR,
  clockOutAt: null, registerShiftId: null, eventLabel: null, isVolunteer: false, autoClosed: false, breaks: [], ...over,
});

const token = () => jwt.sign({ id: BOSS, email: 'boss@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' });
const as = (userId: string, permissions: Record<string, unknown>) =>
  a.getUserByEmail.mockResolvedValue({
    id: userId, email: 'boss@example.com', status: 'active', orgId: '00000000-0000-0000-0000-000000000001', roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Role', systemRole: 'standard', permissions }],
  });
const get = (path: string) => request(app).get(path).set('Authorization', `Bearer ${token()}`);
const patch = (body: unknown) =>
  request(app).patch(`/api/time-clock/entries/${ENTRY_ID}`).set('Authorization', `Bearer ${token()}`).set('X-Register-Id', REGISTER.id).send(body as object);

let registerSeq = 0;

beforeEach(() => {
  // The PIN limiter is keyed per register; a fresh one per test keeps the failure cases from exhausting it.
  REGISTER.id = 'reg-' + ++registerSeq;
  for (const fn of Object.values(a)) fn.mockReset();
  a.getSettings.mockResolvedValue({ timezone: 'America/New_York', features: { timeClock: true }, config: {} });
  a.getActiveUsersWithPin.mockResolvedValue([worker]);
  a.getUserById.mockResolvedValue(worker);
  a.getOpenShiftForRegister.mockResolvedValue(null);
  a.getRegisterById.mockResolvedValue(REGISTER);
  a.closeStaleTimeEntries.mockResolvedValue([]);
  a.listTimeEntries.mockResolvedValue([]);
});

describe('punching', () => {
  it('clocks in, links nothing when no till shift is open, and announces it', async () => {
    a.clockInTimeEntry.mockResolvedValue(entry());
    const res = await request(app).post('/api/time-clock/clock-in').send({ pin: '111111', isVolunteer: true, eventLabel: 'Fall fair' });
    expect(res.status).toBe(201);
    expect(res.body.data.name).toBe('Wendy');
    expect(a.clockInTimeEntry).toHaveBeenCalledWith(expect.objectContaining({ userId: WORKER, registerShiftId: null, isVolunteer: true, eventLabel: 'Fall fair' }));
    expect(a.enqueueOutboxEvent).toHaveBeenCalledWith('timeclock.clocked_in', expect.objectContaining({ userId: WORKER }));
    expect(a.createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ entity: 'time_entry', userId: WORKER }));
  });

  it('links the open till shift only when it is the same person', async () => {
    a.clockInTimeEntry.mockResolvedValue(entry());
    a.getOpenShiftForRegister.mockResolvedValue({ id: 'shift-1', userId: WORKER, lastActivityAt: Date.now() });
    await request(app).post('/api/time-clock/clock-in').send({ pin: '111111' });
    expect(a.clockInTimeEntry).toHaveBeenCalledWith(expect.objectContaining({ registerShiftId: 'shift-1' }));

    a.getOpenShiftForRegister.mockResolvedValue({ id: 'shift-2', userId: BOSS, lastActivityAt: Date.now() });
    await request(app).post('/api/time-clock/clock-in').send({ pin: '111111' });
    expect(a.clockInTimeEntry).toHaveBeenLastCalledWith(expect.objectContaining({ registerShiftId: null }));
  });

  it('refuses a double clock-in', async () => {
    a.clockInTimeEntry.mockResolvedValue(null);
    const res = await request(app).post('/api/time-clock/clock-in').send({ pin: '111111' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ALREADY_CLOCKED_IN');
    expect(a.enqueueOutboxEvent).not.toHaveBeenCalled();
  });

  it('closes a forgotten punch before clocking in so it cannot lock the person out', async () => {
    a.clockInTimeEntry.mockResolvedValue(entry());
    a.closeStaleTimeEntries.mockResolvedValue([entry({ clockOutAt: 1, autoClosed: true })]);
    await request(app).post('/api/time-clock/clock-in').send({ pin: '111111' });
    expect(a.closeStaleTimeEntries).toHaveBeenCalledWith(expect.any(Number), 16 * HOUR, WORKER);
    expect(a.enqueueOutboxEvent).toHaveBeenCalledWith('timeclock.clocked_out', expect.objectContaining({ autoClosed: true }));
  });

  it('is refused while the feature is off', async () => {
    a.getSettings.mockResolvedValue({ features: {} });
    const res = await request(app).post('/api/time-clock/clock-in').send({ pin: '111111' });
    expect(res.status).toBe(400);
    expect(a.getActiveUsersWithPin).not.toHaveBeenCalled();
  });

  it('rejects a PIN nobody holds and a locked one with different codes', async () => {
    const wrong = await request(app).post('/api/time-clock/clock-in').send({ pin: '999999' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe('PIN_INVALID');

    a.getUserById.mockResolvedValue({ ...worker, pinLockedUntil: Date.now() + 60_000 });
    const locked = await request(app).post('/api/time-clock/clock-in').send({ pin: '111111' });
    expect(locked.status).toBe(401);
    expect(locked.body.code).toBe('PIN_LOCKED');
  });

  it('rejects a malformed body', async () => {
    const res = await request(app).post('/api/time-clock/clock-in').send({ pin: 'abc' });
    expect(res.status).toBe(400);
  });

  it('clocks out and reports the minutes worked', async () => {
    a.getOpenTimeEntry.mockResolvedValue(entry());
    a.clockOutTimeEntry.mockResolvedValue(entry({ clockOutAt: Date.now() }));
    const res = await request(app).post('/api/time-clock/clock-out').send({ pin: '111111' });
    expect(res.status).toBe(201);
    expect(a.enqueueOutboxEvent).toHaveBeenCalledWith('timeclock.clocked_out', expect.objectContaining({ autoClosed: false, minutes: 240 }));
  });

  it.each(['clock-out', 'break-start', 'break-end'])('%s without an open entry is a conflict', async (path) => {
    a.getOpenTimeEntry.mockResolvedValue(null);
    const res = await request(app).post(`/api/time-clock/${path}`).send({ pin: '111111' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NOT_CLOCKED_IN');
  });

  it('refuses a second break and an unmatched break end', async () => {
    a.getOpenTimeEntry.mockResolvedValue(entry());
    a.startTimeBreak.mockResolvedValue(null);
    a.endTimeBreak.mockResolvedValue(null);
    expect((await request(app).post('/api/time-clock/break-start').send({ pin: '111111' })).body.code).toBe('ALREADY_ON_BREAK');
    expect((await request(app).post('/api/time-clock/break-end').send({ pin: '111111' })).body.code).toBe('NOT_ON_BREAK');
  });

  it('starts and ends a break', async () => {
    a.getOpenTimeEntry.mockResolvedValue(entry());
    a.startTimeBreak.mockResolvedValue(entry({ breaks: [{ id: 'b', startAt: Date.now(), endAt: null }] }));
    a.endTimeBreak.mockResolvedValue(entry());
    expect((await request(app).post('/api/time-clock/break-start').send({ pin: '111111' })).status).toBe(201);
    expect((await request(app).post('/api/time-clock/break-end').send({ pin: '111111' })).status).toBe(201);
  });
});

describe('reading hours', () => {
  it('shows a standard user only their own hours', async () => {
    as(WORKER, {});
    const res = await get('/api/time-clock/entries');
    expect(res.status).toBe(200);
    expect(a.listTimeEntries).toHaveBeenCalledWith(expect.objectContaining({ userId: WORKER }));
  });

  it('refuses a standard user asking for someone else', async () => {
    as(WORKER, {});
    const res = await get(`/api/time-clock/entries?userId=${BOSS}`);
    expect(res.status).toBe(403);
    expect(a.listTimeEntries).not.toHaveBeenCalled();
  });

  it('lets a holder of timeclock:read see everyone, or one person', async () => {
    as(BOSS, { timeclock: { read: true } });
    await get('/api/time-clock/entries');
    expect(a.listTimeEntries).toHaveBeenLastCalledWith(expect.objectContaining({ userId: undefined }));
    await get(`/api/time-clock/entries?userId=${WORKER}`);
    expect(a.listTimeEntries).toHaveBeenLastCalledWith(expect.objectContaining({ userId: WORKER }));
  });

  it('flags overtime when a week passes the threshold, and not when the setting is off', async () => {
    as(BOSS, { timeclock: { read: true } });
    const now = Date.now();
    a.listTimeEntries.mockResolvedValue([entry({ clockInAt: now - 5 * HOUR, clockOutAt: now - HOUR })]);
    a.getSettings.mockResolvedValue({ timezone: 'UTC', features: { timeClock: true }, config: { overtimeHoursPerWeek: 3 } });
    const on = await get('/api/time-clock/entries');
    expect(on.body.data.people[0]).toMatchObject({ minutes: 240, overtimeMinutes: 60, overtime: true });
    expect(on.body.data.entries[0].clockOutAt).toEqual(expect.stringMatching(/Z$/));

    a.getSettings.mockResolvedValue({ timezone: 'UTC', features: { timeClock: true }, config: { overtimeHoursPerWeek: null } });
    const off = await get('/api/time-clock/entries');
    expect(off.body.data.people[0]).toMatchObject({ overtime: false, overtimeMinutes: 0 });
  });

  it('rejects a range that ends before it starts', async () => {
    as(BOSS, { timeclock: { read: true } });
    const res = await get('/api/time-clock/entries?from=2026-03-10&to=2026-01-01');
    expect(res.status).toBe(400);
  });
});

describe('supervised edits', () => {
  const OUT = new Date(Date.now() - HOUR).toISOString();

  function approveWith(approver: Record<string, unknown>) {
    a.getActiveUsersWithOverridePermission.mockResolvedValue([approver]);
    a.getUserById.mockResolvedValue(approver);
    a.createRegisterOverride.mockImplementation(async (p: Record<string, unknown>) => ({ ...p, id: 'ovr-1', consumedAt: null }));
    a.getRegisterOverridesByPrefix.mockImplementation(async () => [{ ...a.createRegisterOverride.mock.calls[0][0], id: 'ovr-1', consumedAt: null }]);
    a.consumeRegisterOverride.mockResolvedValue({ id: 'ovr-1' });
  }

  beforeEach(() => {
    as(BOSS, { timeclock: { read: true, write: true } });
    a.getTimeEntry.mockResolvedValue(entry());
    a.countOverlappingTimeEntries.mockResolvedValue(0);
    a.editTimeEntry.mockImplementation(async (i: { clockOutAt: number }) => entry({ clockOutAt: i.clockOutAt }));
  });

  it('refuses an edit with no reason', async () => {
    const res = await patch({ clockOutAt: OUT, supervisorPin: '222222' });
    expect(res.status).toBe(400);
    expect(a.editTimeEntry).not.toHaveBeenCalled();
  });

  it('refuses a short reason and an empty change', async () => {
    expect((await patch({ clockOutAt: OUT, reason: 'x', supervisorPin: '222222' })).status).toBe(400);
    expect((await patch({ reason: 'forgot to clock out', supervisorPin: '222222' })).status).toBe(400);
  });

  it('refuses a caller without timeclock:write', async () => {
    as(BOSS, { timeclock: { read: true } });
    const res = await patch({ clockOutAt: OUT, reason: 'forgot to clock out', supervisorPin: '222222' });
    expect(res.status).toBe(403);
  });

  it('refuses a wrong supervisor PIN', async () => {
    approveWith(boss);
    const res = await patch({ clockOutAt: OUT, reason: 'forgot to clock out', supervisorPin: '000000' });
    expect(res.status).toBe(401);
    expect(a.editTimeEntry).not.toHaveBeenCalled();
  });

  it('refuses approval by the person whose hours these are', async () => {
    approveWith({ ...worker, canOverride: true });
    const res = await patch({ clockOutAt: OUT, reason: 'forgot to clock out', supervisorPin: '111111' });
    expect(res.status).toBe(403);
    expect(a.editTimeEntry).not.toHaveBeenCalled();
  });

  it('applies an approved edit and records who edited, who approved and why', async () => {
    approveWith(boss);
    const res = await patch({ clockOutAt: OUT, reason: 'forgot to clock out', supervisorPin: '222222' });
    expect(res.status).toBe(200);
    expect(a.editTimeEntry).toHaveBeenCalledWith(
      expect.objectContaining({ entryId: ENTRY_ID, editorId: BOSS, supervisorId: BOSS, reason: 'forgot to clock out', clockOutAt: Date.parse(OUT) })
    );
    expect(a.consumeRegisterOverride).toHaveBeenCalledWith('ovr-1', expect.objectContaining({ entity: 'time_entry', entityId: ENTRY_ID }));
    expect(a.createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ entity: 'time_entry', action: 'update' }));
  });

  it('refuses edits that are in the future, backwards, overlapping or leave a break outside', async () => {
    const reason = 'fixing the sheet';
    expect((await patch({ clockOutAt: new Date(Date.now() + HOUR).toISOString(), reason, supervisorPin: '222222' })).status).toBe(400);
    expect((await patch({ clockOutAt: new Date(Date.now() - 6 * HOUR).toISOString(), reason, supervisorPin: '222222' })).status).toBe(400);

    a.countOverlappingTimeEntries.mockResolvedValue(1);
    expect((await patch({ clockOutAt: OUT, reason, supervisorPin: '222222' })).body.code).toBe('TIME_ENTRY_OVERLAP');

    a.countOverlappingTimeEntries.mockResolvedValue(0);
    a.getTimeEntry.mockResolvedValue(entry({ breaks: [{ id: 'b', startAt: Date.now() - 2 * HOUR, endAt: Date.now() - 90 * 60_000 }] }));
    expect((await patch({ clockOutAt: new Date(Date.now() - 3 * HOUR).toISOString(), reason, supervisorPin: '222222' })).body.code).toBe('BREAK_OUTSIDE_SHIFT');
    expect(a.editTimeEntry).not.toHaveBeenCalled();
  });

  it('404s for an entry that is not there or belongs to another organization', async () => {
    a.getTimeEntry.mockResolvedValue(null);
    expect((await patch({ clockOutAt: OUT, reason: 'forgot to clock out', supervisorPin: '222222' })).status).toBe(404);
    a.getTimeEntry.mockResolvedValue(entry({ orgId: '99999999-9999-4999-8999-999999999999' }));
    expect((await patch({ clockOutAt: OUT, reason: 'forgot to clock out', supervisorPin: '222222' })).status).toBe(404);
  });
});

describe('the forgotten-punch sweep', () => {
  it('does nothing when the feature is off', async () => {
    a.getSettings.mockResolvedValue({ features: {} });
    expect(await sweepStaleEntries()).toBe(0);
    expect(a.closeStaleTimeEntries).not.toHaveBeenCalled();
  });

  it('closes stale entries using the configured cutoff and announces each', async () => {
    a.getSettings.mockResolvedValue({ features: { timeClock: true }, config: { timeClockMaxShiftHours: 12 } });
    a.closeStaleTimeEntries.mockResolvedValue([entry({ clockOutAt: 1, autoClosed: true })]);
    expect(await sweepStaleEntries(1_000_000_000_000)).toBe(1);
    expect(a.closeStaleTimeEntries).toHaveBeenCalledWith(1_000_000_000_000 - 12 * HOUR, 12 * HOUR, undefined);
    expect(a.enqueueOutboxEvent).toHaveBeenCalledWith('timeclock.clocked_out', expect.objectContaining({ autoClosed: true }));
  });
});
