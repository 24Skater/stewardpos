import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Campaign rules (T-70) with a mock adapter: when a sale may take a campaign, the admin actions and the report arithmetic. */
const adapter = {
  getSettings: vi.fn(),
  getCampaign: vi.fn(),
  listCampaigns: vi.fn(),
  createCampaign: vi.fn(),
  updateCampaign: vi.fn(),
  deleteCampaign: vi.fn(),
  setOrderCampaign: vi.fn(),
  getCampaignTotals: vi.fn(),
  createAuditLog: vi.fn(),
};
vi.mock('../database', () => ({ default: { getAdapter: () => adapter } }));

const campaigns = await import('../campaigns');

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const NOW = Date.parse('2026-06-15T12:00:00Z');
const req = { user: { id: 'u1' }, ip: '127.0.0.1', headers: {} } as never;

const camp = (over: Record<string, unknown> = {}) => ({
  id: ID, name: 'Bake Sale', startsOn: null, endsOn: null, goalCents: null, active: true, externalSource: null, externalId: null, ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  Object.values(adapter).forEach((fn) => fn.mockReset());
  adapter.getSettings.mockResolvedValue({ timezone: 'UTC' });
  adapter.createAuditLog.mockResolvedValue({});
});
afterEach(() => vi.useRealTimers());

describe('which campaign a new sale takes', () => {
  it('takes the register default only while it is active and within its dates', async () => {
    const pick = (c: Record<string, unknown> | null) => {
      adapter.getCampaign.mockResolvedValue(c);
      return campaigns.resolveSaleCampaign({ requested: undefined, registerDefaultId: ID });
    };

    expect(await pick(camp())).toBe(ID);
    expect(await pick(camp({ startsOn: '2026-06-15', endsOn: '2026-06-15' }))).toBe(ID);
    expect(await pick(camp({ active: false }))).toBeNull();
    expect(await pick(camp({ startsOn: '2026-06-16' }))).toBeNull();
    expect(await pick(camp({ endsOn: '2026-06-14' }))).toBeNull();
    expect(await pick(null)).toBeNull();
  });

  it('judges the dates on the store calendar, not the server clock', async () => {
    // 03:00 UTC on the 16th is still the 15th in Los Angeles.
    vi.setSystemTime(Date.parse('2026-06-16T03:00:00Z'));
    adapter.getSettings.mockResolvedValue({ timezone: 'America/Los_Angeles' });
    adapter.getCampaign.mockResolvedValue(camp({ endsOn: '2026-06-15' }));

    expect(await campaigns.resolveSaleCampaign({ requested: undefined, registerDefaultId: ID })).toBe(ID);
  });

  it('takes nothing when the register has no default and the cashier chose nothing', async () => {
    expect(await campaigns.resolveSaleCampaign({ requested: undefined, registerDefaultId: null })).toBeNull();
    expect(adapter.getCampaign).not.toHaveBeenCalled();
  });

  it('lets the cashier clear the default, or pick another open campaign', async () => {
    expect(await campaigns.resolveSaleCampaign({ requested: null, registerDefaultId: ID })).toBeNull();
    expect(adapter.getCampaign).not.toHaveBeenCalled();

    adapter.getCampaign.mockResolvedValue(camp({ id: OTHER }));
    expect(await campaigns.resolveSaleCampaign({ requested: OTHER, registerDefaultId: ID })).toBe(OTHER);
  });

  it('refuses an inactive or out-of-date campaign for a new sale', async () => {
    adapter.getCampaign.mockResolvedValue(camp({ active: false }));
    await expect(campaigns.resolveSaleCampaign({ requested: ID, registerDefaultId: null })).rejects.toThrow(/not open for new sales/);

    adapter.getCampaign.mockResolvedValue(camp({ endsOn: '2026-06-01' }));
    await expect(campaigns.resolveSaleCampaign({ requested: ID, registerDefaultId: null })).rejects.toThrow(/not open/);
  });

  it('still accepts a campaign deactivated while an offline sale waited, and reads its default as of the sale day', async () => {
    adapter.getCampaign.mockResolvedValue(camp({ active: false }));
    const offlineCreatedAt = Date.parse('2026-06-10T12:00:00Z');
    expect(await campaigns.resolveSaleCampaign({ requested: ID, registerDefaultId: null, offlineCreatedAt })).toBe(ID);

    // The default was in its dates when the sale was rung, though it has ended since.
    adapter.getCampaign.mockResolvedValue(camp({ endsOn: '2026-06-12' }));
    expect(await campaigns.resolveSaleCampaign({ requested: undefined, registerDefaultId: ID, offlineCreatedAt })).toBe(ID);
  });

  it('answers an unknown, another org\'s and a malformed id the same way, even offline', async () => {
    adapter.getCampaign.mockResolvedValue(null); // row-level security hides another org's campaign
    const outcomes = await Promise.all(
      [ID, OTHER, 'not-a-uuid'].flatMap((requested) => [undefined, NOW].map((offlineCreatedAt) =>
        campaigns.resolveSaleCampaign({ requested, registerDefaultId: null, offlineCreatedAt }).catch((e: Error) => e)
      ))
    );

    for (const outcome of outcomes) {
      expect(outcome).toMatchObject({ message: 'Unknown campaign', statusCode: 400 });
    }
    // A malformed id never reaches the database.
    expect(adapter.getCampaign).toHaveBeenCalledTimes(4);
  });
});

describe('open campaigns', () => {
  it('lists only those a sale may take today', async () => {
    adapter.listCampaigns.mockResolvedValue([camp(), camp({ id: OTHER, active: false }), camp({ id: 'c3', startsOn: '2026-07-01' })]);
    expect((await campaigns.listOpenCampaigns()).map((c) => c.id)).toEqual([ID]);
  });
});

describe('managing campaigns', () => {
  it('audits a create, an edit and a delete', async () => {
    adapter.createCampaign.mockResolvedValue(camp());
    expect(await campaigns.createCampaign(req, { name: 'Bake Sale' })).toMatchObject({ id: ID });

    adapter.getCampaign.mockResolvedValue(camp());
    adapter.updateCampaign.mockResolvedValue(camp({ active: false }));
    expect(await campaigns.updateCampaign(req, ID, { active: false })).toMatchObject({ active: false });

    adapter.deleteCampaign.mockResolvedValue('deleted');
    await campaigns.deleteCampaign(req, ID);

    expect(adapter.createAuditLog.mock.calls.map(([entry]) => `${entry.action}:${entry.entity}`)).toEqual([
      'create:campaign', 'update:campaign', 'delete:campaign',
    ]);
  });

  it('refuses impossible dates before writing', async () => {
    await expect(campaigns.createCampaign(req, { name: 'x', startsOn: '2026-02-30' })).rejects.toThrow(/real dates/);
    await expect(campaigns.createCampaign(req, { name: 'x', endsOn: '2026-13-45' })).rejects.toThrow(/real dates/);
    await expect(campaigns.createCampaign(req, { name: 'x', startsOn: '2026-06-02', endsOn: '2026-06-01' })).rejects.toThrow(/before it starts/);
    expect(adapter.createCampaign).not.toHaveBeenCalled();

    // An edit is judged against the dates the campaign already has.
    adapter.getCampaign.mockResolvedValue(camp({ startsOn: '2026-06-10' }));
    await expect(campaigns.updateCampaign(req, ID, { endsOn: '2026-06-01' })).rejects.toThrow(/before it starts/);
    expect(adapter.updateCampaign).not.toHaveBeenCalled();
  });

  it('is not found for an unknown or malformed id, and a campaign with sales answers 409', async () => {
    adapter.getCampaign.mockResolvedValue(null);
    await expect(campaigns.updateCampaign(req, ID, { name: 'x' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(campaigns.deleteCampaign(req, 'bad')).rejects.toMatchObject({ statusCode: 404 });

    adapter.getCampaign.mockResolvedValue(camp());
    adapter.updateCampaign.mockResolvedValue(null);
    await expect(campaigns.updateCampaign(req, ID, { name: 'x' })).rejects.toMatchObject({ statusCode: 404 });

    adapter.deleteCampaign.mockResolvedValue('has_sales');
    await expect(campaigns.deleteCampaign(req, ID)).rejects.toMatchObject({ statusCode: 409, message: campaigns.CAMPAIGN_HAS_SALES_MESSAGE });
    adapter.deleteCampaign.mockResolvedValue('not_found');
    await expect(campaigns.deleteCampaign(req, ID)).rejects.toMatchObject({ statusCode: 404 });
    expect(adapter.createAuditLog).not.toHaveBeenCalled();
  });
});

describe('moving a sale to another campaign', () => {
  const ORDER = '33333333-3333-4333-8333-333333333333';

  it('audits the old and the new campaign', async () => {
    adapter.getCampaign.mockResolvedValue(camp({ id: OTHER }));
    adapter.setOrderCampaign.mockResolvedValue({ before: ID, after: OTHER });

    await campaigns.retagOrder(req, ORDER, OTHER);

    expect(adapter.createAuditLog).toHaveBeenCalledTimes(1);
    expect(adapter.createAuditLog.mock.calls[0][0]).toMatchObject({
      action: 'update', entity: 'order', entityId: ORDER,
      before: { campaignId: ID }, after: { campaignId: OTHER },
    });
  });

  it('can clear the campaign, and refuses an unknown campaign or order', async () => {
    adapter.setOrderCampaign.mockResolvedValue({ before: ID, after: null });
    await campaigns.retagOrder(req, ORDER, null);
    expect(adapter.getCampaign).not.toHaveBeenCalled();

    adapter.getCampaign.mockResolvedValue(null);
    await expect(campaigns.retagOrder(req, ORDER, OTHER)).rejects.toMatchObject({ message: 'Unknown campaign', statusCode: 400 });
    adapter.setOrderCampaign.mockResolvedValue(null);
    await expect(campaigns.retagOrder(req, ORDER, null)).rejects.toMatchObject({ statusCode: 404 });
    await expect(campaigns.retagOrder(req, 'bad', null)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('campaign figures', () => {
  const totals = (over: Record<string, unknown> = {}) => ({
    campaignId: ID, orderCount: 3, grossCents: 12000, netCents: 11000, donationCents: 5000, refundedCents: 2500, donationRefundedCents: 1000, ...over,
  });

  it('keeps donations out of sales and takes a refunded donation off the donations, not the sales', async () => {
    adapter.listCampaigns.mockResolvedValue([camp({ goalCents: 20000 })]);
    adapter.getCampaignTotals.mockResolvedValue([totals()]);

    const [row] = await campaigns.getCampaignFigures({ from: 0, to: 1 });

    expect(row).toMatchObject({
      orderCount: 3, gross: 120, net: 110, donations: 40, refunds: 15, netAfterRefunds: 95,
      raised: 135, // 95 of sales plus 40 of donations
      goalPercent: 68, // 13500 of 20000, rounded
    });
  });

  it('reports a campaign with no activity as zeros, no goal as null, and narrows to one campaign', async () => {
    adapter.listCampaigns.mockResolvedValue([camp(), camp({ id: OTHER, name: 'Other' })]);
    adapter.getCampaignTotals.mockResolvedValue([]);

    const all = await campaigns.getCampaignFigures(null);
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({ orderCount: 0, gross: 0, raised: 0, goalPercent: null });

    const one = await campaigns.getCampaignFigures(null, OTHER);
    expect(one.map((r) => r.campaign.id)).toEqual([OTHER]);
    expect(adapter.getCampaignTotals).toHaveBeenLastCalledWith(null, OTHER);
  });

  it('writes the CSV in dollars to the cent, quoting names and defusing formulas', async () => {
    adapter.listCampaigns.mockResolvedValue([camp({ name: '=Big, "Sale"', goalCents: 20000 }), camp({ id: OTHER, name: 'Plain' })]);
    adapter.getCampaignTotals.mockResolvedValue([totals()]);
    const { cell } = await import('../journal');

    const csv = campaigns.campaignFiguresToCsv(await campaigns.getCampaignFigures(null), cell);

    expect(csv.split('\r\n')).toEqual([
      'Campaign,Orders,Gross sales,Refunds,Net sales,Donations,Raised,Goal',
      '"\'=Big, ""Sale""",3,120.00,15.00,95.00,40.00,135.00,200.00',
      'Plain,0,0.00,0.00,0.00,0.00,0.00,',
      '',
    ]);
  });
});
