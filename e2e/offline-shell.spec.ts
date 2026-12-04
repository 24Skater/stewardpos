import { test, expect } from '@playwright/test';

/**
 * T-41: the register screen loads with the network off after one online visit.
 *
 * Needs a production build: the service worker registers only when
 * `import.meta.env.PROD` is true, so run this against the built stack served on
 * baseURL (nginx image), not `vite dev`.
 */
test.describe('offline shell', () => {
  test('register loads from cache with the network off', async ({ page, context }) => {
    await page.goto('/pos');
    await page.waitForSelector('.grid > *', { timeout: 15_000 });

    // Wait for the worker to install and take control; the first load is not controlled.
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForSelector('.grid > *', { timeout: 15_000 });
    expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);

    await context.setOffline(true);
    await page.reload();

    try {
      await expect(page.getByRole('status').filter({ hasText: /Offline/ })).toBeVisible({ timeout: 15_000 });
    } catch (error) {
      const body = await page.innerText('body').catch(() => '(no body)');
      const statuses = await page.getByRole('status').allInnerTexts().catch(() => []);
      throw new Error(`${(error as Error).message}\nurl=${page.url()}\nstatuses=${JSON.stringify(statuses)}\nbody=${body.slice(0, 600)}`);
    }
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
