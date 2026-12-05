/** Register the app-shell service worker, production builds only (dev HMR must not be cached). */
export function registerServiceWorker(isProd: boolean = import.meta.env.PROD): void {
  if (!isProd || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // The offline shell is an enhancement; the app works without it.
    });
  });
}
