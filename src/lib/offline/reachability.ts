/**
 * Whether the server answered the last catalog request (T-41).
 *
 * `navigator.onLine` only says a network interface is up: a till on a working shop LAN
 * with the internet down still reads "online". So the indicator also listens to this.
 */
export const REACHABILITY_EVENT = 'steward-reachability';

let reachable = true;

export function isServerReachable(): boolean {
  return reachable;
}

export function reportServerReachable(ok: boolean): void {
  if (ok === reachable) return;
  reachable = ok;
  window.dispatchEvent(new Event(REACHABILITY_EVENT));
}
