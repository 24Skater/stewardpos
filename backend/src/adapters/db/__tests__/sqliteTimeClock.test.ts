import { expect, it } from 'vitest';
import { describeSqlite, useFreshSqlite, seedUser, DEFAULT_ORG } from './sqliteHarness';

const T0 = 1_700_000_000_000;
const HOUR = 3_600_000;

describeSqlite('time clock on SQLite', () => {
  const h = useFreshSqlite();

  const clockIn = (userId: string, nowMs = T0, over: Record<string, unknown> = {}) =>
    h.adapter.clockInTimeEntry({ orgId: DEFAULT_ORG, userId, registerShiftId: null, eventLabel: null, isVolunteer: false, nowMs, ...over });

  it('clocks in once; a second open entry for the same user is refused, another user is fine', async () => {
    const ann = await seedUser(h.adapter, 'ann@example.com', 'Ann');
    const bob = await seedUser(h.adapter, 'bob@example.com', 'Bob');
    const first = await clockIn(ann, T0, { eventLabel: 'Fall fair', isVolunteer: true });
    expect(first).toMatchObject({ userId: ann, userName: 'Ann', clockInAt: T0, clockOutAt: null, eventLabel: 'Fall fair', isVolunteer: true, autoClosed: false });

    expect(await clockIn(ann, T0 + 1)).toBeNull();
    expect(await clockIn(bob)).not.toBeNull();
    expect((await h.adapter.getOpenTimeEntry(ann))?.id).toBe(first?.id);
  });

  it('allows a new entry once the last one is closed', async () => {
    const ann = await seedUser(h.adapter, 'ann@example.com');
    const first = await clockIn(ann);
    expect((await h.adapter.clockOutTimeEntry(first!.id, T0 + HOUR))?.clockOutAt).toBe(T0 + HOUR);
    expect(await h.adapter.clockOutTimeEntry(first!.id, T0 + 2 * HOUR)).toBeNull();
    expect(await h.adapter.getOpenTimeEntry(ann)).toBeNull();
    expect(await clockIn(ann, T0 + 2 * HOUR)).not.toBeNull();
  });

  it('runs one break at a time, ends it, and closes a running break on clock-out', async () => {
    const ann = await seedUser(h.adapter, 'ann@example.com');
    const entry = (await clockIn(ann))!;
    expect((await h.adapter.startTimeBreak(entry.id, DEFAULT_ORG, T0 + HOUR))?.breaks).toHaveLength(1);
    expect(await h.adapter.startTimeBreak(entry.id, DEFAULT_ORG, T0 + HOUR + 1)).toBeNull();
    expect((await h.adapter.endTimeBreak(entry.id, T0 + 2 * HOUR))?.breaks[0]).toMatchObject({ startAt: T0 + HOUR, endAt: T0 + 2 * HOUR });
    expect(await h.adapter.endTimeBreak(entry.id, T0 + 3 * HOUR)).toBeNull();

    await h.adapter.startTimeBreak(entry.id, DEFAULT_ORG, T0 + 3 * HOUR);
    const closed = await h.adapter.clockOutTimeEntry(entry.id, T0 + 4 * HOUR);
    expect(closed?.breaks[1].endAt).toBe(T0 + 4 * HOUR);
  });

  it('refuses a break on a closed entry', async () => {
    const ann = await seedUser(h.adapter, 'ann@example.com');
    const entry = (await clockIn(ann))!;
    await h.adapter.clockOutTimeEntry(entry.id, T0 + HOUR);
    expect(await h.adapter.startTimeBreak(entry.id, DEFAULT_ORG, T0 + 2 * HOUR)).toBeNull();
  });

  it('lists by clock-in range, newest first, optionally for one user', async () => {
    const ann = await seedUser(h.adapter, 'ann@example.com');
    const bob = await seedUser(h.adapter, 'bob@example.com');
    const a1 = (await clockIn(ann, T0))!;
    await h.adapter.clockOutTimeEntry(a1.id, T0 + HOUR);
    const a2 = (await clockIn(ann, T0 + 5 * HOUR))!;
    await clockIn(bob, T0 + 2 * HOUR);

    const all = await h.adapter.listTimeEntries({ orgId: DEFAULT_ORG, fromMs: T0, toMs: T0 + 10 * HOUR });
    expect(all.map((e) => e.clockInAt)).toEqual([T0 + 5 * HOUR, T0 + 2 * HOUR, T0]);
    expect((await h.adapter.listTimeEntries({ orgId: DEFAULT_ORG, userId: ann, fromMs: T0, toMs: T0 + 10 * HOUR })).map((e) => e.id)).toEqual([a2.id, a1.id]);
    // The end of the range is exclusive.
    expect(await h.adapter.listTimeEntries({ orgId: DEFAULT_ORG, fromMs: T0, toMs: T0 })).toEqual([]);
    expect(await h.adapter.listTimeEntries({ orgId: '00000000-0000-0000-0000-0000000000ff', fromMs: T0, toMs: T0 + 10 * HOUR })).toEqual([]);
  });

  it('counts overlapping entries, treating an open entry as running forever', async () => {
    const ann = await seedUser(h.adapter, 'ann@example.com');
    const first = (await clockIn(ann, T0))!;
    await h.adapter.clockOutTimeEntry(first.id, T0 + 2 * HOUR);
    const open = (await clockIn(ann, T0 + 4 * HOUR))!;

    expect(await h.adapter.countOverlappingTimeEntries(ann, T0 + HOUR, T0 + 3 * HOUR, 'none')).toBe(1);
    expect(await h.adapter.countOverlappingTimeEntries(ann, T0 + 2 * HOUR, T0 + 4 * HOUR, 'none')).toBe(0);
    expect(await h.adapter.countOverlappingTimeEntries(ann, T0 + 3 * HOUR, null, 'none')).toBe(1);
    expect(await h.adapter.countOverlappingTimeEntries(ann, T0 + 3 * HOUR, null, open.id)).toBe(0);
  });

  it('edits the punch times and writes the edit record with before and after', async () => {
    const ann = await seedUser(h.adapter, 'ann@example.com');
    const boss = await seedUser(h.adapter, 'boss@example.com');
    const entry = (await clockIn(ann))!;
    const edited = await h.adapter.editTimeEntry({
      entryId: entry.id, clockInAt: T0 - HOUR, clockOutAt: T0 + 3 * HOUR, orgId: DEFAULT_ORG, editorId: boss, supervisorId: boss,
      reason: 'forgot to clock out', before: { clockInAt: T0, clockOutAt: null }, nowMs: T0 + 9 * HOUR,
    });
    expect(edited).toMatchObject({ clockInAt: T0 - HOUR, clockOutAt: T0 + 3 * HOUR });

    const row = h.db.prepare('SELECT * FROM time_entry_edits WHERE entry_id = ?').get(entry.id) as Record<string, string>;
    expect(row).toMatchObject({ editor_id: boss, supervisor_id: boss, reason: 'forgot to clock out' });
    expect(JSON.parse(row.before)).toEqual({ clockInAt: T0, clockOutAt: null });
    expect(JSON.parse(row.after)).toEqual({ clockInAt: T0 - HOUR, clockOutAt: T0 + 3 * HOUR });
  });

  it('returns null when editing an entry that does not exist', async () => {
    expect(
      await h.adapter.editTimeEntry({
        entryId: 'missing', clockInAt: 1, clockOutAt: 2, orgId: DEFAULT_ORG, editorId: null, supervisorId: null, reason: 'x',
        before: { clockInAt: 0, clockOutAt: null }, nowMs: 3,
      })
    ).toBeNull();
  });

  it('closes forgotten punches at clock-in plus the cutoff, flags them, and ends their break', async () => {
    const ann = await seedUser(h.adapter, 'ann@example.com');
    const bob = await seedUser(h.adapter, 'bob@example.com');
    const stale = (await clockIn(ann, T0))!;
    await h.adapter.startTimeBreak(stale.id, DEFAULT_ORG, T0 + HOUR);
    await clockIn(bob, T0 + 20 * HOUR);

    const closed = await h.adapter.closeStaleTimeEntries(T0 + 17 * HOUR, 16 * HOUR);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ id: stale.id, clockOutAt: T0 + 16 * HOUR, autoClosed: true });
    expect(closed[0].breaks[0].endAt).toBe(T0 + 16 * HOUR);
    expect(await h.adapter.getOpenTimeEntry(ann)).toBeNull();
    expect(await h.adapter.getOpenTimeEntry(bob)).not.toBeNull();
  });

  it('limits the stale close to one user when asked', async () => {
    const ann = await seedUser(h.adapter, 'ann@example.com');
    const bob = await seedUser(h.adapter, 'bob@example.com');
    await clockIn(ann, T0);
    await clockIn(bob, T0);
    expect(await h.adapter.closeStaleTimeEntries(T0 + 20 * HOUR, 16 * HOUR, ann)).toHaveLength(1);
    expect(await h.adapter.getOpenTimeEntry(bob)).not.toBeNull();
  });

  it('keeps working after the user is deleted: their hours go with them, an editor reference is cleared', async () => {
    const ann = await seedUser(h.adapter, 'ann@example.com');
    const boss = await seedUser(h.adapter, 'boss@example.com');
    const entry = (await clockIn(ann))!;
    await h.adapter.editTimeEntry({
      entryId: entry.id, clockInAt: T0, clockOutAt: T0 + HOUR, orgId: DEFAULT_ORG, editorId: boss, supervisorId: boss,
      reason: 'fix', before: { clockInAt: T0, clockOutAt: null }, nowMs: T0,
    });
    expect(await h.adapter.deleteUser(boss)).toBe(true);
    expect(h.db.prepare('SELECT editor_id FROM time_entry_edits WHERE entry_id = ?').get(entry.id)).toEqual({ editor_id: null });
    expect(await h.adapter.deleteUser(ann)).toBe(true);
    expect(await h.adapter.getTimeEntry(entry.id)).toBeNull();
  });
});
