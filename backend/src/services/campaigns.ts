import db from './database';
import { audit } from './audit';
import { storeToday } from './invoices';
import { isOpenOn, UNKNOWN_CAMPAIGN, type Campaign, type CampaignTotals, type NewCampaign } from '../adapters/db/campaigns';
import { NotFoundError, ConflictError, ValidationError } from '../utils/errors';
import { toDollars } from './pricing';
import type { AuthRequest } from '../api/middleware/auth';
import type { ReportRange } from '../adapters/db/reports.types';

/**
 * Campaigns (T-70): fundraisers a sale can be tagged with. One campaign per sale; a register may name a default.
 * A campaign id that is unknown or another org's is the same 400 everywhere it is named: row-level security hides
 * the other org's row, so the lookup comes back empty and no caller can tell the two apart.
 */

export const CAMPAIGN_HAS_SALES_MESSAGE = 'This campaign has sales and cannot be deleted; deactivate it instead';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The campaign in this org, or null; a malformed id is simply not found. */
function findCampaign(id: string): Promise<Campaign | null> {
  return UUID.test(id) ? db.getAdapter().getCampaign(id) : Promise.resolve(null);
}

/** The campaign if it exists in this org, else the unknown-campaign error (a malformed id included, so none leaks a different answer). */
export async function requireCampaign(id: string): Promise<Campaign> {
  const campaign = await findCampaign(id);
  if (!campaign) throw new ValidationError(UNKNOWN_CAMPAIGN);
  return campaign;
}

/**
 * The campaign a new sale is tagged with.
 *
 * `requested`: a campaign id, `null` to clear (the cashier chose none), or undefined to take the register's default.
 * The default only applies while the campaign is open (active and within its dates, judged on the store's calendar,
 * at the time the sale was rung for a queued one). An explicit choice must be open too, except for a queued offline
 * sale: the cashier picked it when it was open, so a campaign deactivated meanwhile still takes that sale.
 */
export async function resolveSaleCampaign(input: {
  requested: string | null | undefined;
  registerDefaultId: string | null;
  offlineCreatedAt?: number;
}): Promise<string | null> {
  if (input.requested === null) return null;
  const today = await storeToday(input.offlineCreatedAt);

  if (input.requested === undefined) {
    if (!input.registerDefaultId) return null;
    const fallback = await db.getAdapter().getCampaign(input.registerDefaultId);
    return fallback && isOpenOn(fallback, today) ? fallback.id : null;
  }

  const chosen = await requireCampaign(input.requested);
  if (input.offlineCreatedAt === undefined && !isOpenOn(chosen, today)) {
    throw new ValidationError(`"${chosen.name}" is not open for new sales`);
  }
  return chosen.id;
}

export async function listOpenCampaigns(): Promise<Campaign[]> {
  const today = await storeToday();
  return (await db.getAdapter().listCampaigns()).filter((c) => isOpenOn(c, today));
}

/** Dates are real calendar days and the end is not before the start. */
function assertDates(startsOn: string | null | undefined, endsOn: string | null | undefined): void {
  for (const day of [startsOn, endsOn]) {
    // V8 rolls 2026-02-30 over to March 2; a round trip catches it.
    const ms = day ? Date.parse(`${day}T00:00:00Z`) : 0;
    if (day && (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day)) {
      throw new ValidationError('Dates must be real dates as YYYY-MM-DD');
    }
  }
  if (startsOn && endsOn && endsOn < startsOn) throw new ValidationError('A campaign cannot end before it starts');
}

export async function createCampaign(req: AuthRequest, input: NewCampaign): Promise<Campaign> {
  assertDates(input.startsOn, input.endsOn);
  const campaign = await db.getAdapter().createCampaign(input);
  await audit(req, { action: 'create', entity: 'campaign', entityId: campaign.id, after: campaign });
  return campaign;
}

export async function updateCampaign(req: AuthRequest, id: string, patch: Partial<NewCampaign>): Promise<Campaign> {
  const adapter = db.getAdapter();
  const before = await findCampaign(id);
  if (!before) throw new NotFoundError('Campaign');
  const merged = { ...before, ...patch };
  assertDates(merged.startsOn, merged.endsOn);
  const campaign = await adapter.updateCampaign(id, patch);
  if (!campaign) throw new NotFoundError('Campaign');
  await audit(req, { action: 'update', entity: 'campaign', entityId: id, before, after: campaign });
  return campaign;
}

export async function deleteCampaign(req: AuthRequest, id: string): Promise<void> {
  const adapter = db.getAdapter();
  const before = await findCampaign(id);
  const outcome = before ? await adapter.deleteCampaign(id) : 'not_found';
  if (outcome === 'not_found') throw new NotFoundError('Campaign');
  if (outcome === 'has_sales') throw new ConflictError(CAMPAIGN_HAS_SALES_MESSAGE);
  await audit(req, { action: 'delete', entity: 'campaign', entityId: id, before });
}

/** An admin moves a sale to another campaign (or none) after the fact, audited with the old and new campaign. */
export async function retagOrder(req: AuthRequest, orderId: string, campaignId: string | null): Promise<void> {
  if (!UUID.test(orderId)) throw new NotFoundError('Order');
  if (campaignId) await requireCampaign(campaignId);
  const change = await db.getAdapter().setOrderCampaign(orderId, campaignId);
  if (!change) throw new NotFoundError('Order');
  await audit(req, {
    action: 'update',
    entity: 'order',
    entityId: orderId,
    before: { campaignId: change.before },
    after: { campaignId: change.after },
  });
}

export interface CampaignFigures {
  campaign: Campaign;
  orderCount: number;
  /** Sales before refunds, never including donations. */
  gross: number;
  net: number;
  donations: number;
  refunds: number;
  /** Net sales less refunds. */
  netAfterRefunds: number;
  /** Sales after refunds plus donations after refunds: what the campaign raised. */
  raised: number;
  /** Raised as whole percent of the goal; null with no goal. May pass 100. */
  goalPercent: number | null;
}

const ZERO: CampaignTotals = { campaignId: '', orderCount: 0, grossCents: 0, netCents: 0, donationCents: 0, refundedCents: 0, donationRefundedCents: 0 };

/**
 * Each campaign's figures, all time or within a range, in dollars. A refunded donation never reduced net sales
 * (donations sit outside it), so it comes off the donation total and not off the sales (as in the sales summary).
 */
export async function getCampaignFigures(range: ReportRange | null, campaignId?: string): Promise<CampaignFigures[]> {
  const adapter = db.getAdapter();
  const [campaigns, totals] = await Promise.all([adapter.listCampaigns(), adapter.getCampaignTotals(range, campaignId)]);
  const byId = new Map(totals.map((t) => [t.campaignId, t]));

  return campaigns
    .filter((c) => !campaignId || c.id === campaignId)
    .map((campaign) => {
      const t = byId.get(campaign.id) ?? ZERO;
      const refundCents = t.refundedCents - t.donationRefundedCents;
      const donationCents = t.donationCents - t.donationRefundedCents;
      const raisedCents = t.netCents - refundCents + donationCents;
      return {
        campaign,
        orderCount: t.orderCount,
        gross: toDollars(t.grossCents),
        net: toDollars(t.netCents),
        donations: toDollars(donationCents),
        refunds: toDollars(refundCents),
        netAfterRefunds: toDollars(t.netCents - refundCents),
        raised: toDollars(raisedCents),
        goalPercent: campaign.goalCents === null ? null : Math.round((raisedCents * 100) / campaign.goalCents),
      };
    });
}

const CSV_HEADER = 'Campaign,Orders,Gross sales,Refunds,Net sales,Donations,Raised,Goal';

/** The campaign report as CSV (dollars to the cent). */
export function campaignFiguresToCsv(rows: readonly CampaignFigures[], cell: (v: string) => string): string {
  const money = (dollars: number) => dollars.toFixed(2);
  const lines = rows.map((r) =>
    [
      r.campaign.name, String(r.orderCount), money(r.gross), money(r.refunds), money(r.netAfterRefunds), money(r.donations), money(r.raised),
      r.campaign.goalCents === null ? '' : money(toDollars(r.campaign.goalCents)),
    ].map(cell).join(',')
  );
  return [CSV_HEADER, ...lines].join('\r\n') + '\r\n';
}
