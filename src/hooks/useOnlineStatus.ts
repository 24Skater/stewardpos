import { useSyncExternalStore } from 'react';
import { isServerReachable, REACHABILITY_EVENT } from '@/lib/offline/reachability';

const EVENTS = ['online', 'offline', REACHABILITY_EVENT];

function subscribe(cb: () => void): () => void {
  EVENTS.forEach((e) => window.addEventListener(e, cb));
  return () => EVENTS.forEach((e) => window.removeEventListener(e, cb));
}

/** True while the browser has a connection and the server answered the last catalog request. */
export function useOnlineStatus(): boolean {
  return useSyncExternalStore(subscribe, () => navigator.onLine && isServerReachable(), () => true);
}
