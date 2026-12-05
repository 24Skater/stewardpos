import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const { orgs, switchOrg } = vi.hoisted(() => ({ orgs: vi.fn(), switchOrg: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, authApi: { ...(actual.authApi as object), orgs, switchOrg } };
});

const { ApiClientError } = await import('@/lib/api-client');
const { default: OrgSwitcher } = await import('../OrgSwitcher');

const A = { orgId: 'a', name: 'Alpha Church', slug: 'alpha', current: true };
const B = { orgId: 'b', name: 'Bravo Church', slug: 'bravo', current: false };

const assign = vi.fn();
const realLocation = window.location;
beforeEach(() => {
  orgs.mockReset();
  switchOrg.mockReset();
  assign.mockReset();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, assign } });
});
afterEach(() => Object.defineProperty(window, 'location', { configurable: true, value: realLocation }));

describe('OrgSwitcher', () => {
  it('lists the orgs with the current one selected when there are two or more', async () => {
    orgs.mockResolvedValue([A, B]);
    render(<OrgSwitcher />);

    const select = (await screen.findByLabelText('Organization')) as HTMLSelectElement;
    expect(select.value).toBe('a');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Alpha Church', 'Bravo Church']);
  });

  it('renders nothing for one org, and nothing when the lookup is refused (standalone)', async () => {
    orgs.mockResolvedValueOnce([A]);
    const { container, unmount } = render(<OrgSwitcher />);
    await waitFor(() => expect(orgs).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
    unmount();

    orgs.mockRejectedValueOnce(new ApiClientError(404, 'Not found'));
    const second = render(<OrgSwitcher />);
    await waitFor(() => expect(orgs).toHaveBeenCalledTimes(2));
    expect(second.container.innerHTML).toBe('');
  });

  it('goes to the hand-off URL the server returns', async () => {
    orgs.mockResolvedValue([A, B]);
    switchOrg.mockResolvedValue({ url: 'https://bravo-stewardpos.app.platform.test/handoff#token=abc' });
    render(<OrgSwitcher />);

    fireEvent.change(await screen.findByLabelText('Organization'), { target: { value: 'b' } });

    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://bravo-stewardpos.app.platform.test/handoff#token=abc'));
    expect(switchOrg).toHaveBeenCalledWith('b');
  });

  it('shows a plain error and stays put when the switch is refused', async () => {
    orgs.mockResolvedValue([A, B]);
    switchOrg.mockRejectedValue(new ApiClientError(404, 'Organization not found'));
    render(<OrgSwitcher />);

    fireEvent.change(await screen.findByLabelText('Organization'), { target: { value: 'b' } });

    expect((await screen.findByRole('alert')).textContent).toMatch(/not found/i);
    expect(assign).not.toHaveBeenCalled();
  });
});
