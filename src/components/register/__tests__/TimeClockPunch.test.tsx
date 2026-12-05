import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiClientError } from '@/lib/api-client';

/** The time clock behind the lock screen: pick a punch, type the PIN, see who was recorded. */

const { punch } = vi.hoisted(() => ({ punch: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, timeClockApi: { punch } };
});
vi.mock('@/lib/auth-store', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, authStore: { ...(actual.authStore as object), setToken: vi.fn(), getToken: () => null } };
});

const LockScreen = (await import('../LockScreen')).default;
const TimeClockPunch = (await import('../TimeClockPunch')).default;

function wrap(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function enterAndSubmit(pin: string) {
  const pad = screen.getByRole('group', { name: 'PIN entry' });
  for (const digit of pin) fireEvent.keyDown(pad, { key: digit });
  fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
}

beforeEach(() => {
  punch.mockReset();
});

describe('TimeClockPunch', () => {
  it('clocks in with the PIN, event and volunteer flag', async () => {
    punch.mockResolvedValue({ name: 'Alex', entry: {} });
    wrap(<TimeClockPunch />);

    fireEvent.change(screen.getByLabelText('Event (optional)'), { target: { value: ' Sunday ' } });
    fireEvent.click(screen.getByLabelText('Volunteer hours'));
    enterAndSubmit('1234');

    expect(await screen.findByText('Alex is clocked in.')).toBeTruthy();
    expect(punch).toHaveBeenCalledWith('clock-in', { pin: '1234', eventLabel: 'Sunday', isVolunteer: true });
  });

  it.each([
    ['Clock out', 'clock-out', 'clocked out'],
    ['Start break', 'break-start', 'on break'],
    ['End break', 'break-end', 'back from break'],
  ])('%s sends only the PIN', async (label, path, done) => {
    punch.mockResolvedValue({ name: 'Alex', entry: {} });
    wrap(<TimeClockPunch />);

    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(screen.queryByLabelText('Event (optional)')).toBeNull();
    enterAndSubmit('1234');

    expect(await screen.findByText(`Alex is ${done}.`)).toBeTruthy();
    expect(punch).toHaveBeenCalledWith(path, { pin: '1234' });
  });

  it('shows the server message when the punch is refused', async () => {
    punch.mockRejectedValue(new ApiClientError(409, 'You are already clocked in', undefined, { code: 'ALREADY_CLOCKED_IN' }));
    wrap(<TimeClockPunch />);

    enterAndSubmit('1234');

    expect((await screen.findByRole('alert')).textContent).toContain('You are already clocked in');
  });

  it('falls back to a plain message for a non-error rejection', async () => {
    punch.mockRejectedValue(undefined);
    wrap(<TimeClockPunch />);

    enterAndSubmit('1234');

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Could not record that punch'));
  });
});

describe('LockScreen time clock', () => {
  it('clocks in from the lock screen and goes back to sign on', async () => {
    punch.mockResolvedValue({ name: 'Sam', entry: {} });
    wrap(<LockScreen displayCode="MAIN-01" />);

    fireEvent.click(screen.getByRole('button', { name: /time clock/i }));
    enterAndSubmit('4321');

    expect(await screen.findByText('Sam is clocked in.')).toBeTruthy();
    expect(punch).toHaveBeenCalledWith('clock-in', { pin: '4321' });

    fireEvent.click(screen.getByRole('button', { name: 'Back to sign on' }));
    expect(screen.queryByRole('button', { name: 'Clock out' })).toBeNull();
    expect(screen.getByRole('group', { name: 'PIN entry' })).toBeTruthy();
  });
});
