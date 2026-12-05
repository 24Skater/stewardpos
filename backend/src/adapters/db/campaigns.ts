import type { DbRow } from './types';

/**
 * Campaigns (T-70): a fundraiser a sale can be tagged with. Shapes and rules both adapters share; none of
 * it touches the database. Dates are the store's calendar days as YYYY-MM-DD, money is integer cents.
 */

export interface Campaign {
  id: string;
  name: string;
  startsOn: string | null;
  endsOn: string | null;
  goalCents: number | null;
  active: boolean;
  externalSource: string | null;
  externalId: string | null;
}

export interface NewCampaign {
  name: string;
  startsOn?: string | null;
  endsOn?: string | null;
  goalCents?: number | null;
  active?: boolean;
  externalSource?: string | null;
  externalId?: string | null;
}

/** What a campaign's orders and refunds added up to, in cents; `donationCents` is inside neither gross nor net. */
export interface CampaignTotals {
  campaignId: string;
  orderCount: number;
  grossCents: number;
  netCents: number;
  donationCents: number;
  refundedCents: number;
  donationRefundedCents: number;
}

export const CAMPAIGN_NAME_TAKEN = 'CAMPAIGN_NAME_TAKEN';

export function campaignFromRow(r: DbRow): Campaign {
  return {
    id: String(r.id),
    name: String(r.name),
    startsOn: r.starts_on ?? null,
    endsOn: r.ends_on ?? null,
    goalCents: r.goal_cents == null ? null : Number(r.goal_cents),
    active: Boolean(r.active),
    externalSource: r.external_source ?? null,
    externalId: r.external_id ?? null,
  };
}

export function totalsFromRows(orders: DbRow[], refunds: DbRow[]): CampaignTotals[] {
  const byId = new Map<string, CampaignTotals>();
  const get = (id: string): CampaignTotals => {
    const row = byId.get(id) ?? { campaignId: id, orderCount: 0, grossCents: 0, netCents: 0, donationCents: 0, refundedCents: 0, donationRefundedCents: 0 };
    byId.set(id, row);
    return row;
  };
  for (const r of orders) {
    Object.assign(get(String(r.campaign_id)), {
      orderCount: Number(r.order_count), grossCents: Number(r.gross), netCents: Number(r.net), donationCents: Number(r.donations),
    });
  }
  for (const r of refunds) {
    Object.assign(get(String(r.campaign_id)), { refundedCents: Number(r.refunded), donationRefundedCents: Number(r.donation_refunded) });
  }
  return [...byId.values()];
}

/** True when a sale could be newly tagged with it today (`today` is the store's date): active and within its dates. */
export function isOpenOn(c: Pick<Campaign, 'active' | 'startsOn' | 'endsOn'>, today: string): boolean {
  return c.active && (c.startsOn === null || c.startsOn <= today) && (c.endsOn === null || today <= c.endsOn);
}

/** The one message for a campaign id that does not exist or belongs to another org, wherever it is named. */
export const UNKNOWN_CAMPAIGN = 'Unknown campaign';
