import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { portfolio, orgs, switchOrg } = vi.hoisted(() => ({ portfolio: vi.fn(), orgs: vi.fn(), switchOrg: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, authApi: { ...(actual.authApi as object), portfolio, orgs, switchOrg } };
});
vi.mock('@/components/AdminLayout', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

const { default: Portfolio } = await import('../admin/Portfolio');

const figures = { salesTodayCents: 12050, salesTodayCount: 3, openInvoicesCount: 2, openInvoicesCents: 4000, activeMembers: 4 };
const A = { orgId: 'a', name: 'Alpha Church', url: 'https://alpha.example', subscriptionState: 'ACTIVE', figures };
const B = { orgId: 'b', name: 'Bravo Church', url: 'https://bravo.example', subscriptionState: 'REVOKED', figures: null };

const assign = vi.fn();
const realLocation = window.location;
const renderPage = () => render(<MemoryRouter><Portfolio /></MemoryRouter>);

beforeEach(() => {
  portfolio.mockReset();
  orgs.mockReset().mockResolvedValue([{ orgId: 'a', name: 'Alpha Church', slug: 'alpha', current: true }]);
  switchOrg.mockReset();
  assign.mockReset();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, assign } });
});
afterEach(() => Object.defineProperty(window, 'location', { configurable: true, value: realLocation }));

describe('Portfolio', () => {
  it('shows each org with its figures, and a plain note where there are none', async () => {
    portfolio.mockResolvedValue([A, B]);
    renderPage();

    expect(await screen.findByText('$120.50 (3)')).toBeTruthy();
    expect(screen.getByText('2 ($40.00)')).toBeTruthy();
    expect(screen.getByText('REVOKED')).toBeTruthy();
    expect(screen.getAllByText('Figures are not available for this organization.')).toHaveLength(1);
  });

  it('opens another org through the switch hand-off, and links the current one to the dashboard', async () => {
    portfolio.mockResolvedValue([A, B]);
    switchOrg.mockResolvedValue({ url: 'https://bravo.example/handoff#token=x' });
    renderPage();

    fireEvent.click(await screen.findByText('Open Bravo Church'));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://bravo.example/handoff#token=x'));
    expect(switchOrg).toHaveBeenCalledWith('b');
    expect((await screen.findByText('Current organization')).closest('a')?.getAttribute('href')).toBe('/admin');
  });

  it('shows no Open button on a standalone install', async () => {
    portfolio.mockResolvedValue([{ ...A, url: null }]);
    orgs.mockRejectedValue(new Error('404'));
    renderPage();

    await screen.findByText('Alpha Church');
    expect(screen.queryByRole('button', { name: /^Open / })).toBeNull();
  });

  it('shows an error when the switch is refused', async () => {
    portfolio.mockResolvedValue([B]);
    switchOrg.mockRejectedValue(new Error('no'));
    renderPage();

    fireEvent.click(await screen.findByText('Open Bravo Church'));
    expect((await screen.findByRole('alert')).textContent).toBe('no');
    expect(assign).not.toHaveBeenCalled();
  });

  it('shows an error when the list cannot be loaded, and an empty note for no orgs', async () => {
    portfolio.mockRejectedValueOnce(new Error('down'));
    const { unmount } = renderPage();
    expect((await screen.findByRole('alert')).textContent).toBe('down');
    unmount();

    portfolio.mockResolvedValueOnce([]);
    renderPage();
    expect(await screen.findByText('No organizations to show.')).toBeTruthy();
  });
});
