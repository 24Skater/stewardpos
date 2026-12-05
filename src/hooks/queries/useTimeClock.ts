import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { timeClockApi, type EditEntryRequest, type PunchAction, type PunchRequest, type TimeClockQuery } from '@/lib/api';
import { queryKeys } from './keys';

/** Hours for a range (your own, or everyone's with `timeclock:read`). */
export function useTimeEntries(query: TimeClockQuery) {
  return useQuery({
    queryKey: queryKeys.timeClock.entries(query),
    queryFn: () => timeClockApi.entries(query),
  });
}

/** A punch at the register: no session, so nothing to invalidate until a manager looks. */
export function usePunch() {
  return useMutation({
    mutationFn: ({ action, body }: { action: PunchAction; body: PunchRequest }) => timeClockApi.punch(action, body),
  });
}

export function useEditTimeEntry() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: EditEntryRequest }) => timeClockApi.editEntry(id, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.timeClock.all });
    },
  });
}
