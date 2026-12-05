import { test, expect, request as playwrightRequest, type Page } from '@playwright/test';
import { pairedRegisterId, pairedRegisterToken } from './helpers';

/**
 * T-43: sell offline, see the queue, be stopped from closing the drawer, sync, and see the
 * server hold the sales.
 *
 * Needs the production build on baseURL (nginx), like offline-shell.spec.ts. The suite shares one
 * register and drawer, so this spec never closes the drawer: it proves the close is blocked and
 * then allowed, and leaves the shift open for the others.
 */

const API = 'http://localhost:3002';
const ADMIN = { email: 'admin@demo.local', password: 'DemoPass!1' };
const SALES = 2;

/** Browser warnings and errors, so a silent failure in the till still shows up in the report. */
const consoleLines: string[] = [];

/** Everything a failed assertion needs, since CI keeps no screenshots. */
async function where(page: Page): Promise<string> {
  const text = await page.evaluate(() => {
    const t = document.body.innerText.replace(/\s+/g, ' ');
    return `${t.slice(0, 300)} ... ${t.slice(-300)}`; // toasts render at the end of body
  }).catch(() => '(page unreadable)');
  return `url=${page.url()} text="${text}" console=${JSON.stringify(consoleLines.slice(-10))}`;
}

async function apiContext() {
  const context = await playwrightRequest.newContext({ baseURL: API });
  const login = await context.post('/api/auth/login', { data: ADMIN });
  const token = (await login.json()).data.token;
  const headers = {
    Authorization: `Bearer ${token}`,
    'X-Register-Id': pairedRegisterId(),
    'X-Register-Token': pairedRegisterToken(),
  };
  return { context, headers };
}

async function waitForTile(page: Page) {
  // By name, like payment-checkout.spec.ts: Apple Juice is seeded in stock with no options.
  // The tile is named by its visible text: name, category, price.
  const tile = page.getByRole('button', { name: /^Apple Juice\b.*\$\d/ });
  await expect(tile, `no Apple Juice tile. ${await where(page)}`).toBeVisible({ timeout: 15_000 });
  return tile;
}

async function sellOneForCash(page: Page) {
  await (await waitForTile(page)).click();
  const line = page.getByRole('button', { name: /^Remove .* from the order$/ }).first();
  // Read the page when the check fails, not before it starts waiting.
  await expect(line).toBeVisible({ timeout: 10_000 }).catch(async () => {
    const cart = await page.getByRole('button', { name: /^Cart \(/ }).first().textContent({ timeout: 2_000 }).catch(() => null);
    throw new Error(`tile did not reach the cart offline. cart=${cart} ${await where(page)}`);
  });
  await page.getByRole('button', { name: /^Checkout|^Complete Sale/i }).first().click();
  const tendered = page.locator('#cashTendered');
  await expect(tendered, `no cash field. ${await where(page)}`).toBeVisible({ timeout: 10_000 });
  await tendered.fill('50');
  await page.getByRole('button', { name: /Complete Sale/i }).first().click();
  // The queue count shows before the till clears the cart; wait for the clear so the next add survives it.
  await expect(tendered, `checkout did not finish. ${await where(page)}`).toBeHidden({ timeout: 15_000 });
}

const status = (page: Page) => page.getByRole('status').filter({ hasText: /Online|Offline/ });

test.describe('offline sales end to end', () => {
  // No retries: the shared shift expires after 300 s without server activity, and three
  // two-minute offline attempts would end it and lock every spec that runs after this one.
  test.describe.configure({ retries: 0 });
  // Bound every action so a hang names its step instead of a bare test timeout.
  test.use({ actionTimeout: 15_000, navigationTimeout: 20_000 });
  test('queue, blocked close, sync, orders and drawer cash on the server', async ({ page, context }) => {
    test.setTimeout(120_000);
    const { context: api, headers } = await apiContext();

    // No other spec opens a drawer, so open one here and close it again at the end (counted exactly).
    const current = async () => (await (await api.get('/api/drawer/current', { headers })).json()).data;
    let openedHere = false;
    if (!(await current())) {
      const opened = await api.post('/api/drawer/open', { headers, data: { openingFloat: 0 } });
      expect(opened.ok(), `could not open a drawer: ${opened.status()} ${await opened.text()}`).toBe(true);
      openedHere = true;
    }
    try {
      await runScenario(page, context, api, headers);
    } finally {
      const open = openedHere ? await current() : null;
      if (open) await api.post('/api/drawer/close', { headers, data: { countedCash: open.expectedCash } });
      await api.dispose();
    }
  });
});

async function runScenario(
  page: Page,
  context: import('@playwright/test').BrowserContext,
  api: import('@playwright/test').APIRequestContext,
  headers: Record<string, string>
): Promise<void> {
  {
    page.on('console', (m) => {
      if (m.type() === 'warning' || m.type() === 'error') consoleLines.push(m.text().slice(0, 200));
    });
    // One online visit so the shell and catalog are cached, then a reload under the worker.
    await page.goto('/pos');
    await waitForTile(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    // Add the tile once online so its options are cached (T-42 needs them offline), then empty the cart.
    await (await waitForTile(page)).click();
    const removeLine = page.getByRole('button', { name: /^Remove .* from the order$/ }).first();
    await expect(removeLine, `tile did not reach the cart online. ${await where(page)}`).toBeVisible({ timeout: 10_000 });
    await removeLine.click();

    const ordersBefore = (await (await api.get('/api/orders', { headers })).json()).data.length;
    const drawerBefore = (await (await api.get('/api/drawer/current', { headers })).json()).data;
    expect(drawerBefore, 'the suite shift needs an open drawer on the paired register').not.toBeNull();

    // Offline. Do not assert on navigator.onLine: the app learns it from failed requests.
    await context.setOffline(true);
    await page.reload();
    await expect(status(page).filter({ hasText: /Offline/ }), `not offline. ${await where(page)}`).toBeVisible({ timeout: 15_000 });

    for (let n = 1; n <= SALES; n += 1) {
      await sellOneForCash(page);
      await expect(status(page), `queue is not ${n}. ${await where(page)}`).toContainText(`${n} unsynced sale${n === 1 ? '' : 's'}`, {
        timeout: 15_000,
      });
    }

    // Back online, but the server refuses orders (503) so the queue stays put while we try to close.
    await page.route('**/api/orders', (route) =>
      route.request().method() === 'POST' ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"success":false}' }) : route.continue()
    );
    await context.setOffline(false);
    await page.reload(); // the reload's catalog requests tell the app the server is reachable again
    await expect(status(page), `still offline. ${await where(page)}`).toContainText('Online', { timeout: 15_000 });
    await expect(status(page), `queue lost. ${await where(page)}`).toContainText(`${SALES} unsynced sales`);

    await page.getByRole('button', { name: 'Drawer', exact: true }).click();
    await page.getByLabel('Counted cash').fill('0');
    await expect(page.getByRole('alert'), `no block message. ${await where(page)}`).toContainText(`${SALES} offline sales are not synced`);
    await expect(page.getByRole('button', { name: 'Close Drawer', exact: true })).toBeDisabled();

    // The server gate, without closing anything: a positive header is refused with the stable code.
    const refused = await api.post('/api/drawer/close', { headers: { ...headers, 'X-Offline-Queue': String(SALES) }, data: { countedCash: 0 } });
    expect(refused.status()).toBe(409);
    expect((await refused.json()).code).toBe('OFFLINE_SALES_PENDING');

    // Let the orders through and sync by hand.
    await page.unroute('**/api/orders');
    // The dialog is modal, so use its own Sync now button rather than the header one.
    await page.getByRole('alert').getByRole('button', { name: /Sync now/ }).click();
    await expect(page.getByRole('alert'), `block did not clear. ${await where(page)}`).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Close Drawer', exact: true })).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(status(page), `queue not empty. ${await where(page)}`).not.toContainText('unsynced');

    // The server has the sales and the drawer counts their cash.
    const orders = (await (await api.get('/api/orders', { headers })).json()).data;
    expect(orders.length).toBe(ordersBefore + SALES);
    const added = orders.slice(0, SALES).reduce((sum: number, o: { total: number }) => sum + o.total, 0);
    const drawerAfter = (await (await api.get('/api/drawer/current', { headers })).json()).data;
    expect(drawerAfter.expectedCash - drawerBefore.expectedCash).toBeCloseTo(added, 2);
  }
}
