import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { displayApi } from '@/lib/api/display';
import { queryKeys } from './keys';

/** Customer displays paired to one register. */

export function useDisplays(registerId: string) {
  return useQuery({
    queryKey: queryKeys.displays.list(registerId),
    queryFn: () => displayApi.list(registerId),
  });
}

function useRefreshing<TVars, TResult>(registerId: string, mutationFn: (vars: TVars) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.displays.list(registerId) }),
  });
}

export const useCreateDisplay = (registerId: string) =>
  useRefreshing(registerId, (isTouch: boolean) => displayApi.create(registerId, isTouch));

export const useSetDisplayTouch = (registerId: string) =>
  useRefreshing(registerId, ({ displayId, isTouch }: { displayId: string; isTouch: boolean }) =>
    displayApi.setTouch(registerId, displayId, isTouch)
  );

export const useRevokeDisplay = (registerId: string) =>
  useRefreshing(registerId, (displayId: string) => displayApi.revoke(registerId, displayId));
