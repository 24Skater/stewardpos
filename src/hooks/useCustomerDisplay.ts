import { useCallback, useEffect, useState } from 'react';
import type { DisplaySnapshot } from '@/lib/api/display';
import type { TipRequest } from '@/lib/tips';
import {
  DISPLAY_CHANNEL,
  DisplayAuthError,
  THANK_YOU_MS,
  clearDisplayToken,
  getDisplayToken,
  isSnapshot,
  pairDisplay,
  readSnapshots,
  sendTip,
  setDisplayToken,
} from '@/lib/customer-display-client';

const RECONNECT_MS = 3000;

export type DisplayConnection = 'unpaired' | 'connecting' | 'live' | 'offline' | 'mirror';

/** Waits `ms`, or until aborted. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * What the customer display page shows and how it gets it.
 *
 * Paired (a stored token): follows the server's stream and reconnects when it drops. A refused token is
 * forgotten, so a revoked screen falls back to the pairing form. Unpaired: listens on a BroadcastChannel
 * for the register in the same browser, which mirrors the read-only view and offers no tip input.
 */
export function useCustomerDisplay() {
  const [token, setToken] = useState<string | null>(getDisplayToken);
  const [snapshot, setSnapshot] = useState<DisplaySnapshot | null>(null);
  const [connection, setConnection] = useState<DisplayConnection>(token ? 'connecting' : 'unpaired');

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      while (!signal.aborted) {
        try {
          setConnection('connecting');
          await readSnapshots(
            token,
            (next) => {
              setSnapshot(next);
              setConnection('live');
            },
            signal
          );
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof DisplayAuthError) {
            clearDisplayToken();
            setToken(null);
            setSnapshot(null);
            setConnection('unpaired');
            return;
          }
        }
        setConnection('offline');
        await pause(RECONNECT_MS, signal);
      }
    })();
    return () => controller.abort();
  }, [token]);

  useEffect(() => {
    if (token || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(DISPLAY_CHANNEL);
    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (!isSnapshot(event.data)) return;
      setSnapshot(event.data);
      setConnection('mirror');
    };
    return () => channel.close();
  }, [token]);

  // The server stops reporting a thank-you after the same interval; this keeps the screen honest between pushes.
  const thankYou = snapshot?.thankYou === true;
  useEffect(() => {
    if (!thankYou) return;
    const timer = setTimeout(
      () => setSnapshot((current) => (current ? { ...current, thankYou: false, paymentStatus: 'idle' } : current)),
      THANK_YOU_MS
    );
    return () => clearTimeout(timer);
  }, [thankYou, snapshot]);

  const pair = useCallback(async (code: string) => {
    const next = await pairDisplay(code);
    setDisplayToken(next);
    setToken(next);
  }, []);

  const choose = useCallback(
    async (tip: TipRequest) => {
      if (!token) throw new Error('This screen is not paired');
      await sendTip(token, tip);
    },
    [token]
  );

  return { snapshot, connection, pair, choose };
}
