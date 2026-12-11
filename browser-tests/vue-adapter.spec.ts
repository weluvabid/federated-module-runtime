import { expect, test } from '@playwright/test';

test('mounts, updates, replaces and unmounts Vue module generations in a real browser', async ({
  page,
}) => {
  await page.goto('/browser-tests/fixtures/vue/index.html');

  await expect(page.getByRole('status')).toHaveText('Vue runtime ready');

  const mount = page.getByTestId('module-slot');

  await page.getByRole('button', { name: 'Activate Vue catalog v1' }).click();

  await expect(mount.getByTestId('vue-module-root')).toContainText('Vue catalog · release 1');
  await expect(mount.getByText('Provider release 1')).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Vue catalog v1 active');
  await expect(mount.locator('[data-fmr-vue-root]')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => window.fmrVueCounters?.mounted)).toBe(1);
  await expect.poll(() => page.evaluate(() => window.fmrVueCounters?.mountedWhileDetached)).toBe(1);

  await mount.getByRole('button', { name: 'Count 0' }).click();
  await expect(mount.getByRole('button', { name: 'Count 1' })).toBeVisible();

  await page.getByRole('button', { name: 'Attempt failed Vue replacement' }).click();

  await expect(page.getByRole('status')).toContainText('replacement failed');
  await expect(mount.getByTestId('vue-module-root')).toContainText('Vue catalog · release 1');
  await expect(mount.locator('[data-fmr-vue-root]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Replace with Vue v2' }).click();

  await expect(mount.getByTestId('vue-module-root')).toContainText('Vue catalog · release 2');
  await expect(page.getByRole('status')).toHaveText('Vue catalog v2 active');
  await expect(mount.locator('[data-fmr-vue-root]')).toHaveCount(1);
  await expect(mount.getByRole('button', { name: 'Count 0' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.fmrVueCounters?.mounted)).toBe(2);
  await expect.poll(() => page.evaluate(() => window.fmrVueCounters?.unmounted)).toBe(1);

  await page.getByRole('button', { name: 'Shutdown Vue runtime' }).click();

  await expect(mount.locator('[data-fmr-vue-root]')).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText('Vue runtime shut down');
  await expect.poll(() => page.evaluate(() => window.fmrVueCounters?.unmounted)).toBe(2);
});
