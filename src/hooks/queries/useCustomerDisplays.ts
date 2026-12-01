import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { displayApi } from '@/lib/api';
import { queryKeys } from './keys';

/** Live (not revoked) displays, optionally for one register. */
export function useCustomerDisplays(registerId?: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.customerDisplays.list(registerId),
    queryFn: () => displayApi.list(registerId),
    enabled,
  });
}

function useInvalidating<V, R>(fn: (v: V) => Promise<R>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.customerDisplays.all }),
  });
}

export const useCreateCustomerDisplay = () =>
  useInvalidating((body: { registerId: string; isTouch: boolean }) => displayApi.create(body));
export const useSetDisplayTouch = () =>
  useInvalidating(({ id, isTouch }: { id: string; isTouch: boolean }) => displayApi.setTouch(id, isTouch));
export const useRevokeCustomerDisplay = () => useInvalidating((id: string) => displayApi.revoke(id));
