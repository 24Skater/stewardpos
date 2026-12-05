import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

/** The Campaigns tab of the reports screen (T-70): the report for the picked range, and its CSV download. */

const idle = { data: undefined, isLoading: false, error: null };
const campaignReport = { data: undefined as unknown, isLoading: false, error: null as unknown };
const useCampaignReport = vi.fn((_range: unknown) => campaignReport);
const reportCsv = vi.fn();
const settingsState: { data: { features: object; timezone?: string } | undefined; isLoading: boolean } = {
  data: { features: {} },
  isLoading: false,
};

vi.mock('@/hooks/queries', () => ({
  useSalesReport: () => idle,
  useRegisterReport: () => idle,
  useCashierReport: () => idle,
  useLossPreventionReport: () => idle,
  useTaxByRateReport: () => idle,
  useGiftCardLiabilityReport: () => idle,
  useArAgingReport: () => idle,
  useMarginReport: () => idle,
  useCampaignReport: (range: unknown) => useCampaignReport(range),
  useSettings: () => settingsState,
  useStoreTimezone: () => settingsState.data?.timezone ?? 'UTC',
  useRegisters: () => ({ data: [] }),
  useLocations: () => ({ data: [] }),
}));
vi.mock('@/lib/api', () => ({
  campaignsApi: { reportCsv: (query: unknown) => reportCsv(query) },
  quotesApi: { list: vi.fn(async () => []) },
}));
vi.mock('@/components/AdminLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const { default: AdminReports } = await import('../admin/AdminReports');

const figures = {
  campaign: { id: 'c1', name: 'Bake Sale', startsOn: null, endsOn: null, goalCents: null, active: true, externalSource: null, externalId: null },
  orderCount: 2, gross: 30, net: 30, donations: 5, refunds: 0, netAfterRefunds: 30, raised: 35, goalPercent: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  campaignReport.data = { from: 0, to: 1, campaigns: [figures] };
  campaignReport.error = null;
  settingsState.data = { features: {} };
  settingsState.isLoading = false;
});

const openTab = () => fireEvent.mouseDown(screen.getByRole('tab', { name: /campaigns/i }), { button: 0 });

describe('the reports screen and the store zone', () => {
  it('asks for nothing until the store settings have loaded, then asks once in the store zone', () => {
    settingsState.data = undefined;
    settingsState.isLoading = true;
    const view = render(<MemoryRouter><AdminReports /></MemoryRouter>);

    expect(screen.getByRole('status')).toHaveTextContent(/loading store settings/i);
    expect(useCampaignReport).not.toHaveBeenCalled();

    settingsState.data = { features: {}, timezone: 'Pacific/Tongatapu' };
    settingsState.isLoading = false;
    view.rerender(<MemoryRouter><AdminReports /></MemoryRouter>);

    const asked = useCampaignReport.mock.calls.map(([range]) => range);
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked.map((range) => JSON.stringify(range))).size).toBe(1);
  });
});

describe('the Campaigns tab of the reports screen', () => {
  it('shows what each campaign raised in the picked range', async () => {
    render(<MemoryRouter><AdminReports /></MemoryRouter>);
    openTab();

    expect(await screen.findByText('Bake Sale')).toBeInTheDocument();
    expect(screen.getByText('$35.00')).toBeInTheDocument();
    // The range, not the register or location narrowing, is what reaches the campaign report.
    expect(useCampaignReport.mock.calls[0][0]).toEqual(expect.objectContaining({ from: expect.any(String), to: expect.any(String) }));
    expect(useCampaignReport.mock.calls[0][0]).not.toHaveProperty('registerIds');
  });

  it('shows a load failure in the tab', async () => {
    campaignReport.data = undefined;
    campaignReport.error = new Error('Boom');
    render(<MemoryRouter><AdminReports /></MemoryRouter>);
    openTab();

    expect(await screen.findByText('The campaign report could not be loaded')).toBeInTheDocument();
  });

  it('downloads the CSV for the same range', async () => {
    reportCsv.mockResolvedValue(new Blob(['x']));
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: revoke });
    render(<MemoryRouter><AdminReports /></MemoryRouter>);
    openTab();

    fireEvent.click(await screen.findByRole('button', { name: /download csv/i }));

    await waitFor(() => expect(revoke).toHaveBeenCalled());
    expect(reportCsv).toHaveBeenCalledWith(expect.objectContaining({ from: expect.any(String) }));
  });
});
