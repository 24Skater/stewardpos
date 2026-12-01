import { useCallback, useEffect, useRef } from 'react';
import { displayApi, type DisplayCartRequest } from '@/lib/api/display';
import { DISPLAY_CHANNEL, THANK_YOU_MS } from '@/lib/customer-display-client';
import { logger } from '@/lib/logger';
import type { TipRequest } from '@/lib/tips';

const PUSH_DEBOUNCE_MS = 300;
const CHOICE_POLL_MS = 2000;

interface DisplayLinkOptions {
  /** The `customerDisplay` feature; when off this hook does nothing. */
  enabled: boolean;
  /** The cart as the register has it. Changes are pushed, so memoise on the cart's own inputs. */
  cart: DisplayCartRequest;
  /** Poll for a tip the customer picked; only while tips are on. */
  watchTips: boolean;
  onTip: (tip: TipRequest) => void;
}

/**
 * Keeps the customer display in step with this register.
 *
 * Pushes the cart (never prices) after a short pause, relays the server's read-only reply to any display
 * opened from this browser, and applies a tip the customer chose on a paired touch screen. The tip lands
 * in the register's own state; checkout still prices it on the server like any other tip.
 * Returns `announcePaid` for the moment a sale completes.
 */
export function useDisplayLink({ enabled, cart, watchTips, onTip }: DisplayLinkOptions): { announcePaid: () => void } {
  const channel = useRef<BroadcastChannel | null>(null);
  const lastChoice = useRef<string | null>(null);
  const paidAt = useRef(0);
  const onTipRef = useRef(onTip);
  onTipRef.current = onTip;

  useEffect(() => {
    if (!enabled || typeof BroadcastChannel === 'undefined') return;
    channel.current = new BroadcastChannel(DISPLAY_CHANNEL);
    return () => {
      channel.current?.close();
      channel.current = null;
    };
  }, [enabled]);

  const push = useCallback(async (body: DisplayCartRequest) => {
    try {
      const snapshot = await displayApi.putCart(body);
      channel.current?.postMessage(snapshot);
    } catch (error) {
      // A display problem must never get in the way of a sale.
      logger.warn('Could not update the customer display', error);
    }
  }, []);

  const key = JSON.stringify(cart);
  const hasSale = cart.items.length > 0 || (cart.giftCards?.length ?? 0) > 0;
  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => {
      // The register empties its cart as the sale completes; that must not cut the thank-you short.
      if (!hasSale && Date.now() - paidAt.current < THANK_YOU_MS) return;
      void push(cart);
    }, PUSH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // `key` stands for `cart`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key, push]);

  useEffect(() => {
    if (!enabled || !watchTips || !hasSale) return;
    const poll = setInterval(() => {
      displayApi
        .choice()
        .then((choice) => {
          if (!choice || choice.id === lastChoice.current) return;
          lastChoice.current = choice.id;
          onTipRef.current(choice.tip);
        })
        .catch((error: unknown) => logger.warn('Could not read the customer tip choice', error));
    }, CHOICE_POLL_MS);
    return () => clearInterval(poll);
  }, [enabled, watchTips, hasSale]);

  const announcePaid = useCallback(() => {
    if (!enabled) return;
    paidAt.current = Date.now();
    void push({ items: [], paymentStatus: 'paid' });
  }, [enabled, push]);

  return { announcePaid };
}
