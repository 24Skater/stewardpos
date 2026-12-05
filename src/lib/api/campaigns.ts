import { apiClient } from '../api-client';
import { qs } from './qs';

/** Campaigns (fundraisers), `backend/src/api/routes/campaigns.ts`. Goals are cents; figures are dollars like every report. */
export interface Campaign {
  id: string;
  name: string;
  /** `YYYY-MM-DD` in the store's calendar, or null for no limit. */
  startsOn: string | null;
  endsOn: string | null;
  goalCents: number | null;
  active: boolean;
  externalSource: string | null;
  externalId: string | null;
}

export interface CampaignInput {
  name: string;
  startsOn?: string | null;
  endsOn?: string | null;
  goalCents?: number | null;
  active?: boolean;
}

export interface CampaignFigures {
  campaign: Campaign;
  orderCount: number;
  /** Sales before refunds; donations are never inside it. */
  gross: number;
  net: number;
  donations: number;
  refunds: number;
  netAfterRefunds: number;
  /** Sales after refunds plus donations: what the campaign raised. */
  raised: number;
  /** Raised as a whole percent of the goal; null with no goal; may pass 100. */
  goalPercent: number | null;
}

/** What a register can tag a sale with right now, and the one its register names by default. */
export interface OpenCampaigns {
  campaigns: Array<{ id: string; name: string }>;
  defaultCampaignId: string | null;
}

export interface CampaignReportQuery {
  from?: string;
  to?: string;
  campaignId?: string;
}

export interface CampaignReport {
  from: number;
  to: number;
  campaigns: CampaignFigures[];
}

export const campaignsApi = {
  list: () => apiClient.get<CampaignFigures[]>('/api/campaigns'),
  open: () => apiClient.get<OpenCampaigns>('/api/campaigns/open'),
  create: (body: CampaignInput) => apiClient.post<Campaign>('/api/campaigns', body),
  update: (id: string, body: Partial<CampaignInput>) => apiClient.patch<Campaign>(`/api/campaigns/${id}`, body),
  remove: (id: string) => apiClient.delete<null>(`/api/campaigns/${id}`),
  report: (query: CampaignReportQuery) => apiClient.get<CampaignReport>(`/api/reports/campaigns${qs(query)}`),
  reportCsv: (query: CampaignReportQuery) => apiClient.getBlob(`/api/reports/campaigns.csv${qs(query)}`),
  /** An admin moves a sale to another campaign, or clears it (null). */
  retag: (orderId: string, campaignId: string | null) =>
    apiClient.patch<{ orderId: string; campaignId: string | null }>(`/api/orders/${orderId}/campaign`, { campaignId }),
};
