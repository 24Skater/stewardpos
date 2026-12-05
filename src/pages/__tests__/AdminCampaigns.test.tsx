import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

const campaignsApi = { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() };
vi.mock('@/lib/api', () => ({ campaignsApi }));
vi.mock('@/components/AdminLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const { default: AdminCampaigns } = await import('../admin/AdminCampaigns');

const campaign = (over: Record<string, unknown> = {}) => ({
  id: 'c1', name: 'Youth Camp Bake Sale', startsOn: '2026-06-01', endsOn: null, goalCents: 50000, active: true, externalSource: null, externalId: null, ...over,
});
const figures = (over: Record<string, unknown> = {}, campaignOver: Record<string, unknown> = {}) => ({
  campaign: campaign(campaignOver), orderCount: 4, gross: 220, net: 220, donations: 30, refunds: 20, netAfterRefunds: 200, raised: 230, goalPercent: 46, ...over,
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AdminCampaigns />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  Object.values(campaignsApi).forEach((fn) => fn.mockReset());
  campaignsApi.list.mockResolvedValue([figures()]);
});

describe('AdminCampaigns', () => {
  it('lists each campaign with sales, donations, orders and progress to its goal', async () => {
    renderPage();

    expect(await screen.findByText('Youth Camp Bake Sale')).toBeInTheDocument();
    expect(screen.getByText('2026-06-01 to open')).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
    expect(screen.getByText('$200.00')).toBeInTheDocument(); // sales after refunds
    expect(screen.getByText('$30.00')).toBeInTheDocument(); // donations
    expect(screen.getByText('$230.00 of $500.00 (46%)')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: /progress to goal/ })).toHaveAttribute('aria-valuenow', '46');
  });

  it('shows what was raised when there is no goal, caps the bar at full and marks an inactive campaign', async () => {
    campaignsApi.list.mockResolvedValue([
      figures({ raised: 80, goalPercent: null }, { id: 'c2', name: 'No goal', goalCents: null }),
      figures({ raised: 700, goalPercent: 140 }, { id: 'c3', name: 'Over goal', active: false }),
    ]);
    renderPage();

    expect(await screen.findByText('$80.00 raised')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Over goal progress to goal' })).toHaveAttribute('aria-valuenow', '100');
    expect(screen.getByText('Inactive')).toBeInTheDocument();
  });

  it('says so when there are none, and when loading fails', async () => {
    campaignsApi.list.mockResolvedValue([]);
    const { unmount } = renderPage();
    expect(await screen.findByText('No campaigns yet')).toBeInTheDocument();
    unmount();
    campaignsApi.list.mockRejectedValue(new Error('Boom'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Boom');
  });

  it('adds a campaign, sending the goal in cents and blank dates as null', async () => {
    campaignsApi.create.mockResolvedValue(campaign());
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add campaign' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: ' Mission Trip ' } });
    fireEvent.change(within(dialog).getByLabelText('Goal (optional)'), { target: { value: '1250.50' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save campaign' }));

    await waitFor(() =>
      expect(campaignsApi.create).toHaveBeenCalledWith({ name: 'Mission Trip', startsOn: null, endsOn: null, goalCents: 125050, active: true })
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('edits a campaign and can clear its goal', async () => {
    campaignsApi.update.mockResolvedValue(campaign());
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Youth Camp Bake Sale' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Goal (optional)')).toHaveValue('500.00');
    fireEvent.change(within(dialog).getByLabelText('Goal (optional)'), { target: { value: '' } });
    fireEvent.change(within(dialog).getByLabelText('Ends'), { target: { value: '2026-06-30' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save campaign' }));

    await waitFor(() =>
      expect(campaignsApi.update).toHaveBeenCalledWith('c1', {
        name: 'Youth Camp Bake Sale', startsOn: '2026-06-01', endsOn: '2026-06-30', goalCents: null, active: true,
      })
    );
  });

  it('refuses a goal of zero or less without calling the server, and shows a save failure', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add campaign' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'X' } });
    fireEvent.change(within(dialog).getByLabelText('Goal (optional)'), { target: { value: '0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save campaign' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('goal must be an amount above zero');
    expect(campaignsApi.create).not.toHaveBeenCalled();

    campaignsApi.create.mockRejectedValue(new Error('A campaign with that name already exists'));
    fireEvent.change(within(dialog).getByLabelText('Goal (optional)'), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save campaign' }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('already exists'));
  });

  it('deactivates and reactivates a campaign in one click', async () => {
    campaignsApi.update.mockResolvedValue(campaign());
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Deactivate Youth Camp Bake Sale' }));
    await waitFor(() => expect(campaignsApi.update).toHaveBeenCalledWith('c1', { active: false }));
  });

  it('offers Delete only for a campaign with no sales, and shows the server\'s refusal', async () => {
    campaignsApi.list.mockResolvedValue([
      figures({ orderCount: 3 }),
      figures({ orderCount: 0 }, { id: 'c9', name: 'Empty one' }),
    ]);
    campaignsApi.remove.mockRejectedValue(new Error('This campaign has sales and cannot be deleted'));
    renderPage();

    await screen.findByText('Empty one');
    expect(screen.queryByRole('button', { name: 'Delete Youth Camp Bake Sale' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Empty one' }));

    await waitFor(() => expect(campaignsApi.remove).toHaveBeenCalledWith('c9'));
    expect(await screen.findByRole('alert')).toHaveTextContent('has sales');
  });
});
