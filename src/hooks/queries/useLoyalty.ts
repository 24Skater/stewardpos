import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { loyaltyApi, type LoyaltyProgramInput } from '@/lib/api';
import { queryKeys } from './keys';

/** The store's loyalty mode and program. */
export function useLoyaltyProgram(enabled = true) {
  return useQuery({ queryKey: queryKeys.loyalty.program, queryFn: () => loyaltyApi.program(), enabled });
}

export function useSaveLoyaltyProgram() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: LoyaltyProgramInput) => loyaltyApi.saveProgram(body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.loyalty.program }),
  });
}

/**
 * A customer's points, fetched only when asked (`enabled`). No stale time: a balance can be spent
 * on another register, so each customer pick reads it fresh.
 */
export function useLoyaltyLookup(customerId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.loyalty.customer(customerId ?? ''),
    queryFn: () => loyaltyApi.lookup(customerId as string),
    enabled: enabled && Boolean(customerId),
    staleTime: 0,
  });
}
