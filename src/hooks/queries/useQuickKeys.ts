import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { quickKeysApi } from '@/lib/api';
import { queryKeys } from './keys';

/** The grid the till shows: its own keys, else the store-wide ones. */
export function useEffectiveQuickKeys(enabled = true) {
  return useQuery({
    queryKey: queryKeys.quickKeys.effective,
    queryFn: () => quickKeysApi.effective(),
    staleTime: 30_000,
    enabled,
  });
}

/** Exactly one grid, for the admin editor. */
export function useQuickKeyGrid(registerId: string | null) {
  return useQuery({
    queryKey: queryKeys.quickKeys.grid(registerId),
    queryFn: () => quickKeysApi.list(registerId),
  });
}

export function useSaveQuickKeys() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ registerId, productIds }: { registerId: string | null; productIds: string[] }) =>
      quickKeysApi.save(registerId, productIds),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.quickKeys.all });
    },
  });
}
