import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiClientError } from '@/lib/api-client';
import type { HoursResponse, TimeEntry } from '@/lib/api';
import type { AuthSession } from '@/lib/auth';

/** Hours by person and event, the raw entries, supervised edits, and the CSV of what is on screen. */

const { entries, editEntry, listUsers, exportToCSV } = vi.hoisted(() => ({
  entries: vi.fn(),
  editEntry: vi.fn(),
  listUsers: vi.fn(),
  exportToCSV: vi.fn(),
}));
let canWrite = true;

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, timeClockApi: { entries, editEntry }, adminApi: { users: { list: listUsers } } };
});
vi.mock('@/lib/export-core', () => ({ exportToCSV }));
vi.mock('@/components/AdminLayout', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('@/hooks/queries/useSession', () => ({ useSession: () => ({ data: { canWrite } as unknown as AuthSession }) }));
vi.mock('@/lib/auth', () => ({
  hasPermission: (session: unknown, domain: string, action: string) =>
    domain === 'timeclock' && (action === 'read' || (session as { canWrite: boolean }).canWrite),
}));

const Page = (await import('../AdminTimeClock')).default;

const entry: TimeEntry = {
  id: 'e1',
  userId: 'u1',
  userName: 'Alex',
  clockInAt: '2026-03-02T15:00:00.000Z',
  clockOutAt: '2026-03-02T23:30:00.000Z',
  registerShiftId: null,
  eventLabel: 'Sunday',
  isVolunteer: true,
  autoClosed: true,
  breaks: [],
  workedMinutes: 480,
  breakMinutes: 30,
};

const hours: HoursResponse = {
  range: { from: '2026-03-02', to: '2026-03-08', timezone: 'America/Chicago' },
  overtimeHoursPerWeek: 40,
  entries: [entry, { ...entry, id: 'e2', userId: 'u2', userName: 'Sam', clockOutAt: null, isVolunteer: false, autoClosed: false, eventLabel: null }],
  people: [
    { userId: 'u1', userName: 'Alex', minutes: 2640, overtimeMinutes: 240, overtime: true, weeks: [{ weekStart: '2026-03-02', minutes: 2640, overtimeMinutes: 240 }] },
    { userId: 'u2', userName: 'Sam', minutes: 60, overtimeMinutes: 0, overtime: false, weeks: [{ weekStart: '2026-03-02', minutes: 60, overtimeMinutes: 0 }] },
  ],
};

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  entries.mockReset();
  editEntry.mockReset();
  listUsers.mockReset();
  exportToCSV.mockReset();
  canWrite = true;
  entries.mockResolvedValue(hours);
  listUsers.mockResolvedValue([{ id: 'u1', name: 'Alex' }]);
});

describe('AdminTimeClock', () => {
  it('shows hours by person with overtime, by event, and the entries', async () => {
    mount();

    expect(await screen.findByText('Hours by person')).toBeTruthy();
    expect(screen.getByText('44h 00m')).toBeTruthy();
    expect(screen.getByText('4h 00m')).toBeTruthy();
    expect(screen.getByText(/Overtime over 40h a week/)).toBeTruthy();
    expect(screen.getByText('No event')).toBeTruthy();
    expect(screen.getByText('Still clocked in')).toBeTruthy();
    expect(screen.getByText('Auto-closed')).toBeTruthy();
    expect(screen.getAllByText('2026-03-02 09:00')).toHaveLength(2);
  });

  it('asks the server again when the date range changes', async () => {
    mount();
    await screen.findByText('Hours by person');

    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-02-23' } });

    await waitFor(() => expect(entries).toHaveBeenLastCalledWith({ userId: undefined, from: '2026-02-23', to: undefined }));
  });

  it('exports the entries on screen as CSV rows', async () => {
    mount();
    await screen.findByText('Hours by person');

    fireEvent.click(screen.getByRole('button', { name: /export csv/i }));

    const [rows, filename] = exportToCSV.mock.calls[0] as [Array<Record<string, unknown>>, string];
    expect(filename).toBe('time-clock-2026-03-02-to-2026-03-08.csv');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ Name: 'Alex', 'Clock in': '2026-03-02 09:00', 'Worked hours': 8, Volunteer: 'yes' });
  });

  it('disables the export when there is nothing to write', async () => {
    entries.mockResolvedValue({ ...hours, entries: [], people: [] });
    mount();

    expect(await screen.findByText('No hours in this range.')).toBeTruthy();
    expect((screen.getByRole('button', { name: /export csv/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('says so when the hours cannot be loaded', async () => {
    entries.mockRejectedValue(new Error('off'));
    mount();

    expect((await screen.findByRole('alert')).textContent).toContain('Could not load hours');
  });

  it('hides Edit without timeclock write', async () => {
    canWrite = false;
    mount();
    await screen.findByText('Hours by person');

    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('corrects a clock-out with a reason and a supervisor PIN, sending UTC', async () => {
    editEntry.mockResolvedValue(entry);
    mount();
    await screen.findByText('Hours by person');

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1]);
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Clock out'), { target: { value: '2026-03-02T17:00' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Forgot to clock out' } });
    fireEvent.change(screen.getByLabelText('Supervisor PIN'), { target: { value: '99a99' } });
    fireEvent.click(save);

    await waitFor(() =>
      expect(editEntry).toHaveBeenCalledWith('e2', {
        clockOutAt: '2026-03-02T23:00:00.000Z',
        reason: 'Forgot to clock out',
        supervisorPin: '9999',
      })
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
  });

  it('keeps the dialog open and shows the refusal', async () => {
    editEntry.mockRejectedValue(new ApiClientError(409, 'That would overlap another entry for this person', undefined, { code: 'TIME_ENTRY_OVERLAP' }));
    mount();
    await screen.findByText('Hours by person');

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
    fireEvent.change(screen.getByLabelText('Clock in'), { target: { value: '2026-03-02T08:00' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Early start' } });
    fireEvent.change(screen.getByLabelText('Supervisor PIN'), { target: { value: '9999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect((await screen.findByText(/would overlap another entry/)).textContent).toBeTruthy();
    expect(editEntry.mock.calls[0][1]).toMatchObject({ clockInAt: '2026-03-02T14:00:00.000Z' });
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
