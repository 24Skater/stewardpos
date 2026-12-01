import { useCallback, useEffect, useRef } from 'react';
import { DISPLAY_CHANNEL, displayApi, type DisplayCartRequest, type DisplayView } from '@/lib/api';
import type { TipRequest } from '@/lib/tips';
import { logger } from '@/lib/logger';

const PUSH_DEBOUNCE_MS = 250;
const TIP_POLL_MS = 2000;

const EMPTY_CART: DisplayCartRequest = { items: [], paymentStatus: 'idle' };

interface Options {
  enabled: boolean;
  /** The cart as the register would quote it, without prices; null when there is nothing to show. */
  cart: DisplayCartRequest | null;
  /** A tip the customer chose on the display (null: they chose none). Applied before tender. */
  onCustomerTip: (tip: TipRequest | null) => void;
}

/**
 * Keeps the customer display in step with the register. The server prices the cart and returns the
 * view, which is also handed to a display window opened from this one (BroadcastChannel fallback).
 * A failure here is logged and never blocks the sale.
 */
export function useCustomerDisplaySync({ enabled, cart, onCustomerTip }: Options): { markPaid: () => void } {
  const lastCart = useRef<DisplayCartRequest | null>(null);
  const lastTip = useRef<string>('null');
  const onTipRef = useRef(onCustomerTip);
  onTipRef.current = onCustomerTip;

  const push = useCallback(async (body: DisplayCartRequest) => {
    try {
      const { view, tip } = await displayApi.pushCart(body);
      if (typeof BroadcastChannel !== 'undefined') {
        const channel = new BroadcastChannel(DISPLAY_CHANNEL);
        channel.postMessage(view satisfies DisplayView);
        channel.close();
      }
      const seen = JSON.stringify(tip);
      if (seen !== lastTip.current) {
        lastTip.current = seen;
        onTipRef.current(tip);
      }
    } catch (error) {
      logger.warn('Customer display did not update', error);
    }
  }, []);

  const cartKey = JSON.stringify(cart);
  useEffect(() => {
    if (!enabled) return;
    lastCart.current = cart;
    if (!cart) lastTip.current = 'null';
    const timer = setTimeout(() => void push(cart ?? EMPTY_CART), PUSH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // cartKey captures every input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, cartKey, push]);

  // The customer's tip arrives on the server; the register asks for it while a sale is open.
  useEffect(() => {
    if (!enabled || !cart) return;
    const timer = setInterval(() => {
      displayApi
        .chosenTip()
        .then(({ tip }) => {
          const seen = JSON.stringify(tip);
          if (seen === lastTip.current) return;
          lastTip.current = seen;
          onTipRef.current(tip);
        })
        .catch((error: unknown) => logger.warn('Could not read the customer tip', error));
    }, TIP_POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, cart !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  const markPaid = useCallback(() => {
    if (lastCart.current) void push({ ...lastCart.current, paymentStatus: 'paid' });
  }, [push]);

  return { markPaid };
}
