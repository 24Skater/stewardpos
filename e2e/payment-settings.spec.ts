import { test, expect } from '@playwright/test';
import { navigateToPaymentSettings } from './helpers';

test.describe('Payment Methods — Admin Settings', () => {
  test.beforeEach(async ({ page }) => {
    await navigateToPaymentSettings(page);
  });

  test('shows the Payments tab with the cash and card toggles, and no Zelle switch', async ({ page }) => {
    await expect(page.getByTestId('cash-toggle')).toBeVisible();
    await expect(page.getByTestId('card-toggle')).toBeVisible();
    await expect(page.getByTestId('zelle-toggle')).toHaveCount(0);
  });

  test('Cash is enabled by default', async ({ page }) => {
    const cashToggle = page.getByTestId('cash-toggle');
    await expect(cashToggle).toHaveAttribute('data-state', 'checked');
  });

  test('enabling Card reveals the provider selector', async ({ page }) => {
    const cardToggle = page.getByTestId('card-toggle');
    const state = await cardToggle.getAttribute('data-state');
    if (state === 'checked') {
      await cardToggle.click();
    }
    await expect(page.getByTestId('card-provider-select')).not.toBeVisible();
    await cardToggle.click();
    await expect(page.getByTestId('card-provider-select')).toBeVisible();
    // Reset
    await cardToggle.click();
  });

  test('saves payment method settings and persists on reload', async ({ page }) => {
    // Ensure Card starts disabled
    const cardToggle = page.getByTestId('card-toggle');
    if (await cardToggle.getAttribute('data-state') === 'checked') {
      await cardToggle.click();
      await page.click('button:has-text("Save Settings")');
      await page.waitForTimeout(500);
      await navigateToPaymentSettings(page);
    }

    await cardToggle.click();
    await page.click('button:has-text("Save Settings")');
    await expect(page.getByText('Settings saved successfully', { exact: true }).first()).toBeVisible({ timeout: 5_000 });

    // Reload and verify persistence
    await navigateToPaymentSettings(page);
    await expect(page.getByTestId('card-toggle')).toHaveAttribute('data-state', 'checked');

    // Restore: disable Card
    await page.getByTestId('card-toggle').click();
    await page.click('button:has-text("Save Settings")');
    await expect(page.getByText('Settings saved successfully', { exact: true }).first()).toBeVisible({ timeout: 5_000 });
  });
});
