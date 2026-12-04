import { test, expect } from '@playwright/test';

/**
 * T-41: the register screen loads with the network off after one online visit.
 *
 * Needs a production build: the service worker registers only when
 * `import.meta.env.PROD` is true, so run this against the built stack served on
 * baseURL (nginx image), not `vite dev`.
 */
// Temporary diagnostic (T-41): what the page and its stored credentials look like at each step.
async function snap(page: import('@playwright/test').Page, label: string): Promise<void> {
  const keys = await page.evaluate(() => Object.keys(localStorage).sort().join(',')).catch(() => '?');
  const body = (await page.innerText('body').catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
  console.log(`[offline-diag] ${label} url=${page.url()} keys=${keys} body=${body}`);
}

test.describe('offline shell', () => {
  test('register loads from cache with the network off', async ({ page, context }) => {
    await page.goto('/pos');
    await page.waitForSelector('.grid > *', { timeout: 15_000 });
    await snap(page, 'first load');

    // Wait for the worker to install and take control; the first load is not controlled.
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForSelector('.grid > *', { timeout: 15_000 });
    expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await snap(page, 'online reload');

    await context.setOffline(true);
    await page.reload();
    await page.waitForTimeout(3000);
    await snap(page, 'offline reload');

    await expect(page.getByRole('status').filter({ hasText: /Offline/ })).toBeVisible({ timeout: 15_000 });
    // Products come from IndexedDB, so tiles still render.
    await page.waitForSelector('.grid > *', { timeout: 15_000 });

    await context.setOffline(false);
  });

  test('service worker never caches API responses', async ({ page }) => {
    await page.goto('/pos');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForSelector('.grid > *', { timeout: 15_000 });

    const cachedApi = await page.evaluate(async () => {
      const urls: string[] = [];
      for (const name of await caches.keys()) {
        for (const req of await (await caches.open(name)).keys()) urls.push(new URL(req.url).pathname);
      }
      return urls.filter((p) => p.startsWith('/api/'));
    });
    expect(cachedApi).toEqual([]);
  });
});
