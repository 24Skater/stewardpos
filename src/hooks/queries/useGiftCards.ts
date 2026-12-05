import { useQuery } from '@tanstack/react-query';
import { giftCardsApi } from '@/lib/api';
import { queryKeys } from './keys';

/** One page of cards, newest first. Balances, last four and status only; the server sends no code. */
export function useGiftCardList(limit: number, offset: number) {
  return useQuery({
    queryKey: queryKeys.giftCards.list(limit, offset),
    queryFn: () => giftCardsApi.list({ limit, offset }),
  });
}

/** A card's ledger rows, fetched only once a card is picked. */
export function useGiftCardHistory(id: string | null) {
  return useQuery({
    queryKey: queryKeys.giftCards.history(id ?? ''),
    queryFn: () => giftCardsApi.history(id as string),
    enabled: Boolean(id),
  });
}
