import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, tag, type Harness } from './harness';

/**
 * The time clock against a real Postgres: the partial unique indexes that refuse a double clock-in
 * and a second break, the overlap check with an open entry, the edit record's JSONB, and the
 * user-delete cascade. Rows are found by the ids this file created; the database is shared.
 */
let h: Harness;
const mark = tag();
const userIds: string[] = [];
const ORG = '00000000-0000-0000-0000-000000000001';
const T0 = Date.parse('2005-03-02T09:00:00Z');
const HOUR = 3_600_000;

beforeAll(async () => {
  h = await connect();
}, 30_000);

afterAll(async () => {
  // Hours block a user delete, so remove them first (breaks and edits go with their entries).
  await h.query('DELETE FROM time_entries WHERE user_id = ANY($1::uuid[])', [userIds]);
  await h.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds]);
  await h.close();
});

async function user(name: string): Promise<string> {
  const created = await h.adapter.createUser({ email: `${mark}-${name}@example.com`, passwordHash: 'hash', name: `${mark} ${name}` });
  userIds.push(String(created.id));
  return String(created.id);
}

const clockIn = (userId: string, nowMs: number) =>
  h.adapter.clockInTimeEntry({ orgId: ORG, userId, registerShiftId: null, eventLabel: null, isVolunteer: false, nowMs });

describe('time clock on Postgres', () => {
  it('refuses a second open entry and allows one after clock-out', async () => {
    const ann = await user('ann');
    const first = await clockIn(ann, T0);
    expect(first).toMatchObject({ userId: ann, clockInAt: T0, clockOutAt: null });
    expect(await clockIn(ann, T0 + 1)).toBeNull();

    expect((await h.adapter.clockOutTimeEntry(first!.id, T0 + HOUR))?.clockOutAt).toBe(T0 + HOUR);
    expect(await h.adapter.clockOutTimeEntry(first!.id, T0 + 2 * HOUR)).toBeNull();
    expect(await clockIn(ann, T0 + 2 * HOUR)).not.toBeNull();
  });

  it('runs one break at a time and closes it on clock-out', async () => {
    const bob = await user('bob');
    const entry = (await clockIn(bob, T0))!;
    expect((await h.adapter.startTimeBreak(entry.id, ORG, T0 + HOUR))?.breaks).toHaveLength(1);
    expect(await h.adapter.startTimeBreak(entry.id, ORG, T0 + HOUR + 1)).toBeNull();
    const closed = await h.adapter.clockOutTimeEntry(entry.id, T0 + 2 * HOUR);
    expect(closed?.breaks[0]).toMatchObject({ startAt: T0 + HOUR, endAt: T0 + 2 * HOUR });
    expect(await h.adapter.endTimeBreak(entry.id, T0 + 3 * HOUR)).toBeNull();
  });

  it('lists by clock-in range and counts overlaps, an open entry running forever', async () => {
    const cy = await user('cy');
    const first = (await clockIn(cy, T0))!;
    await h.adapter.clockOutTimeEntry(first.id, T0 + 2 * HOUR);
    const open = (await clockIn(cy, T0 + 4 * HOUR))!;

    const listed = await h.adapter.listTimeEntries({ orgId: ORG, userId: cy, fromMs: T0, toMs: T0 + 10 * HOUR });
    expect(listed.map((e) => e.id)).toEqual([open.id, first.id]);
    expect(await h.adapter.countOverlappingTimeEntries(cy, T0 + HOUR, T0 + 3 * HOUR, first.id)).toBe(0);
    expect(await h.adapter.countOverlappingTimeEntries(cy, T0 + 3 * HOUR, null, first.id)).toBe(1);
    expect(await h.adapter.countOverlappingTimeEntries(cy, T0 + 3 * HOUR, null, open.id)).toBe(0);
  });

  it('edits punch times and writes the edit record', async () => {
    const dee = await user('dee');
    const boss = await user('boss');
    const entry = (await clockIn(dee, T0))!;
    const edited = await h.adapter.editTimeEntry({
      entryId: entry.id, clockInAt: T0 - HOUR, clockOutAt: T0 + 3 * HOUR, orgId: ORG, editorId: boss, supervisorId: boss,
      reason: 'forgot to clock out', before: { clockInAt: T0, clockOutAt: null }, nowMs: T0 + 9 * HOUR,
    });
    expect(edited).toMatchObject({ clockInAt: T0 - HOUR, clockOutAt: T0 + 3 * HOUR });
    const rows = await h.query('SELECT * FROM time_entry_edits WHERE entry_id = $1', [entry.id]);
    expect(rows.rows[0]).toMatchObject({ editor_id: boss, supervisor_id: boss, reason: 'forgot to clock out', before: { clockInAt: T0, clockOutAt: null } });
  });

  it('closes forgotten punches for one user, flags them and ends their break', async () => {
    const eve = await user('eve');
    const stale = (await clockIn(eve, T0))!;
    await h.adapter.startTimeBreak(stale.id, ORG, T0 + HOUR);
    const closed = await h.adapter.closeStaleTimeEntries(T0 + 17 * HOUR, 16 * HOUR, eve);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ id: stale.id, clockOutAt: T0 + 16 * HOUR, autoClosed: true });
    expect(closed[0].breaks[0].endAt).toBe(T0 + 16 * HOUR);
  });

  it('refuses to delete a user with hours and clears an editor reference', async () => {
    const fay = await user('fay');
    const boss = await user('boss2');
    const entry = (await clockIn(fay, T0))!;
    await h.adapter.editTimeEntry({
      entryId: entry.id, clockInAt: T0, clockOutAt: T0 + HOUR, orgId: ORG, editorId: boss, supervisorId: boss,
      reason: 'fix', before: { clockInAt: T0, clockOutAt: null }, nowMs: T0,
    });
    await h.query('DELETE FROM users WHERE id = $1', [boss]);
    const edit = await h.query('SELECT editor_id FROM time_entry_edits WHERE entry_id = $1', [entry.id]);
    expect(edit.rows[0].editor_id).toBeNull();
    await expect(h.query('DELETE FROM users WHERE id = $1', [fay])).rejects.toThrow();
    expect(await h.adapter.getTimeEntry(entry.id)).not.toBeNull();
  });
});
