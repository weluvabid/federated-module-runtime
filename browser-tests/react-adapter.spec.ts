import { expect, test } from '@playwright/test';

test('mounts, updates, replaces and unmounts React module generations in a real browser', async ({
  page,
}) => {
  await page.goto('/browser-tests/fixtures/react/index.html');

  await expect(page.getByRole('status')).toHaveText('React runtime ready');

  const mount = page.getByTestId('module-slot');

  await page.getByRole('button', { name: 'Activate React catalog v1' }).click();

  await expect(mount.getByTestId('react-module-root')).toContainText('React catalog · release 1');
  await expect(page.getByRole('status')).toHaveText('React catalog v1 active');
  await expect(mount.locator('[data-fmr-react-root]')).toHaveCount(1);

  await mount.getByRole('button', { name: 'Count 0' }).click();
  await expect(mount.getByRole('button', { name: 'Count 1' })).toBeVisible();

  await expect.poll(() => page.evaluate(() => window.fmrReactCounters?.mounted)).toBe(1);

  await page.getByRole('button', { name: 'Attempt failed React replacement' }).click();

  await expect(page.getByRole('status')).toContainText('replacement failed');
  await expect(mount.getByTestId('react-module-root')).toContainText('React catalog · release 1');
  await expect(mount.locator('[data-fmr-react-root]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Replace with React v2' }).click();

  await expect(mount.getByTestId('react-module-root')).toContainText('React catalog · release 2');
  await expect(page.getByRole('status')).toHaveText('React catalog v2 active');
  await expect(mount.locator('[data-fmr-react-root]')).toHaveCount(1);
  await expect(mount.getByRole('button', { name: 'Count 0' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.fmrReactCounters?.mounted)).toBe(2);
  await expect.poll(() => page.evaluate(() => window.fmrReactCounters?.unmounted)).toBe(1);

  await page.getByRole('button', { name: 'Shutdown React runtime' }).click();

  await expect(mount.locator('[data-fmr-react-root]')).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText('React runtime shut down');
  await expect.poll(() => page.evaluate(() => window.fmrReactCounters?.unmounted)).toBe(2);
});
