import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { campaignsApi } from '@/lib/api';
import type { CampaignInput, CampaignReportQuery } from '@/lib/api';
import { queryKeys } from './keys';

/** Every campaign with its all-time figures (admin screen). */
export function useCampaigns() {
  return useQuery({ queryKey: queryKeys.campaigns.all, queryFn: () => campaignsApi.list() });
}

/** What this register may tag a sale with today; a failure just means no picker. */
export function useOpenCampaigns(enabled = true) {
  return useQuery({ queryKey: queryKeys.campaigns.open, queryFn: () => campaignsApi.open(), enabled, retry: false });
}

export function useSaveCampaign() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string | null; body: Partial<CampaignInput> }) =>
      id ? campaignsApi.update(id, body) : campaignsApi.create(body as CampaignInput),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.campaigns.root }),
  });
}

export function useDeleteCampaign() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => campaignsApi.remove(id),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.campaigns.root }),
  });
}

export function useCampaignReport(query: CampaignReportQuery) {
  return useQuery({
    queryKey: queryKeys.campaigns.report(query),
    queryFn: () => campaignsApi.report(query),
    staleTime: 60_000,
  });
}
