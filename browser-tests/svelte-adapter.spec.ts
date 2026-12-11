import { expect, test } from '@playwright/test';

test('mounts, updates, replaces and unmounts Svelte module generations in a real browser', async ({
  page,
}) => {
  await page.goto('/browser-tests/fixtures/svelte/index.html');

  await expect(page.getByRole('status')).toHaveText('Svelte runtime ready');

  const mount = page.getByTestId('module-slot');

  await page.getByRole('button', { name: 'Activate Svelte catalog v1' }).click();

  await expect(mount.getByTestId('svelte-module-root')).toContainText('Svelte catalog · release 1');
  await expect(mount.getByText('Provider release 1')).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Svelte catalog v1 active');
  await expect(mount.locator('[data-fmr-svelte-root]')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => window.fmrSvelteCounters?.mounted)).toBe(1);
  await expect
    .poll(() => page.evaluate(() => window.fmrSvelteCounters?.mountedWhileDetached))
    .toBe(1);

  await mount.getByRole('button', { name: 'Count 0' }).click();
  await expect(mount.getByRole('button', { name: 'Count 1' })).toBeVisible();

  await page.getByRole('button', { name: 'Attempt failed Svelte replacement' }).click();

  await expect(page.getByRole('status')).toContainText('replacement failed');
  await expect(mount.getByTestId('svelte-module-root')).toContainText('Svelte catalog · release 1');
  await expect(mount.locator('[data-fmr-svelte-root]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Replace with Svelte v2' }).click();

  await expect(mount.getByTestId('svelte-module-root')).toContainText('Svelte catalog · release 2');
  await expect(page.getByRole('status')).toHaveText('Svelte catalog v2 active');
  await expect(mount.locator('[data-fmr-svelte-root]')).toHaveCount(1);
  await expect(mount.getByRole('button', { name: 'Count 0' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.fmrSvelteCounters?.mounted)).toBe(2);
  await expect.poll(() => page.evaluate(() => window.fmrSvelteCounters?.unmounted)).toBe(1);

  await page.getByRole('button', { name: 'Shutdown Svelte runtime' }).click();

  await expect(mount.locator('[data-fmr-svelte-root]')).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText('Svelte runtime shut down');
  await expect.poll(() => page.evaluate(() => window.fmrSvelteCounters?.unmounted)).toBe(2);
});
