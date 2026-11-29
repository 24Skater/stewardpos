import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { purchaseOrdersApi, vendorsApi } from '@/lib/api';
import type { NewPurchaseOrder, PurchaseOrderAction, PurchaseOrderStatus, ReceiveLine, VendorInput } from '@/lib/api';
import { queryKeys } from './keys';

export function useVendors() {
  return useQuery({ queryKey: queryKeys.vendors.all, queryFn: () => vendorsApi.list() });
}

function useInvalidate(key: readonly unknown[]) {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: key });
}

export function useCreateVendor() {
  const invalidate = useInvalidate(queryKeys.vendors.all);
  return useMutation({ mutationFn: (body: VendorInput) => vendorsApi.create(body), onSuccess: invalidate });
}

export function useUpdateVendor() {
  const invalidate = useInvalidate(queryKeys.vendors.all);
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<VendorInput> }) => vendorsApi.update(id, body),
    onSuccess: invalidate,
  });
}

/** One page of purchase orders, newest first; `status` undefined means all. */
export function usePurchaseOrderList(status: PurchaseOrderStatus | undefined, limit: number, offset: number) {
  return useQuery({
    queryKey: queryKeys.purchaseOrders.list(status ?? 'all', limit, offset),
    queryFn: () => purchaseOrdersApi.list({ status, limit, offset }),
  });
}

export function usePurchaseOrder(id: string | null) {
  return useQuery({
    queryKey: queryKeys.purchaseOrders.detail(id ?? ''),
    queryFn: () => purchaseOrdersApi.get(id as string),
    enabled: Boolean(id),
  });
}

/** Low-stock variants grouped by vendor; only fetched while the suggestions dialog is open. */
export function useSuggestedPurchaseOrders(enabled: boolean) {
  return useQuery({ queryKey: queryKeys.purchaseOrders.suggested, queryFn: () => purchaseOrdersApi.suggested(), enabled });
}

export function useCreatePurchaseOrder() {
  const invalidate = useInvalidate(queryKeys.purchaseOrders.all);
  return useMutation({ mutationFn: (body: NewPurchaseOrder) => purchaseOrdersApi.create(body), onSuccess: invalidate });
}

export function usePurchaseOrderAction() {
  const invalidate = useInvalidate(queryKeys.purchaseOrders.all);
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: PurchaseOrderAction }) => purchaseOrdersApi.transition(id, action),
    onSuccess: invalidate,
  });
}

/** Receiving also changes stock, so product queries are refreshed too. */
export function useReceivePurchaseOrder() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, lines }: { id: string; lines: ReceiveLine[] }) => purchaseOrdersApi.receive(id, lines),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.purchaseOrders.all }),
        client.invalidateQueries({ queryKey: queryKeys.products.all }),
      ]),
  });
}
