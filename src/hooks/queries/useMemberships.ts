import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { customersApi, membershipsApi } from '@/lib/api';
import type {
  EnrolRequest,
  MembershipPaymentRequest,
  MembershipPlanInput,
  SubscriptionAction,
  SubscriptionQuery,
} from '@/lib/api';
import { queryKeys } from './keys';

export function useMembershipPlans() {
  return useQuery({ queryKey: queryKeys.memberships.plans, queryFn: () => membershipsApi.listPlans() });
}

/** The picked customer's active plan, for the register badge. Only asked once a customer is picked. */
export function useCustomerMembership(customerId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.memberships.customer(customerId ?? ''),
    queryFn: () => customersApi.membership(customerId as string),
    enabled: !!customerId,
  });
}

export function useSubscriptions(query: SubscriptionQuery = {}) {
  return useQuery({
    queryKey: queryKeys.memberships.subscriptions(query.customerId ?? '', query.status ?? ''),
    queryFn: () => membershipsApi.listSubscriptions(query),
  });
}

function useInvalidateMemberships() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: queryKeys.memberships.all });
}

/** No id creates a plan; with one, edits it. */
export function useSavePlan() {
  const invalidate = useInvalidateMemberships();
  return useMutation({
    mutationFn: ({ id, body }: { id?: string; body: MembershipPlanInput }) =>
      id ? membershipsApi.updatePlan(id, body) : membershipsApi.createPlan(body),
    onSuccess: invalidate,
  });
}

export function useEnrol() {
  const invalidate = useInvalidateMemberships();
  return useMutation({ mutationFn: (body: EnrolRequest) => membershipsApi.enrol(body), onSuccess: invalidate });
}

export function useSubscriptionAction() {
  const invalidate = useInvalidateMemberships();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: SubscriptionAction }) => membershipsApi.act(id, action),
    onSuccess: invalidate,
  });
}

export function usePaySubscription() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: MembershipPaymentRequest }) => membershipsApi.pay(id, body),
    onSuccess: () => Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.memberships.all }),
      client.invalidateQueries({ queryKey: queryKeys.invoices.all }),
    ]),
  });
}

export function useBeginCardSetup() {
  return useMutation({ mutationFn: (id: string) => membershipsApi.beginCardSetup(id) });
}

export function useSaveCard() {
  const invalidate = useInvalidateMemberships();
  return useMutation({ mutationFn: ({ id, setupToken }: { id: string; setupToken: string }) => membershipsApi.saveCard(id, setupToken), onSuccess: invalidate });
}

export function useRemoveCard() {
  const invalidate = useInvalidateMemberships();
  return useMutation({ mutationFn: (id: string) => membershipsApi.removeCard(id), onSuccess: invalidate });
}
