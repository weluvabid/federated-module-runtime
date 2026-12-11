import { expect, test } from '@playwright/test';

test('loads native ESM through import maps and URL resolution in a real browser', async ({
  page,
}) => {
  await page.goto('/browser-tests/fixtures/native-esm/index.html');

  await expect(page.getByRole('status')).toHaveText('Runtime ready');
  await expect(page.getByRole('status')).toHaveAttribute('data-telemetry', 'bridge-attached');

  await page.getByRole('button', { name: 'Activate catalog v1' }).click();

  const mount = page.getByTestId('module-slot');

  await expect(mount.getByTestId('module-root')).toHaveAttribute('data-artifact', 'catalog-v1');
  await expect(mount).toContainText('Catalog module · release 1');
  await expect(page.getByRole('status')).toHaveText('Catalog v1 active');

  await page.getByRole('button', { name: 'Replace with v2' }).click();

  await expect(mount.getByTestId('module-root')).toHaveAttribute('data-artifact', 'catalog-v2');
  await expect(mount).toContainText('Catalog module · release 2');
  await expect(mount.locator('[data-testid="module-root"]')).toHaveCount(1);
  await expect(page.getByRole('status')).toHaveText('Catalog v2 active');

  const eventLog = page.getByTestId('runtime-events');

  await expect(eventLog).toContainText('activate');
  await expect(eventLog).toContainText('replace');

  await page.getByRole('button', { name: 'Shutdown runtime' }).click();

  await expect(mount.locator('[data-testid="module-root"]')).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText('Runtime shut down');
  await expect(page.getByRole('button', { name: 'Activate catalog v1' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Replace with v2' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Shutdown runtime' })).toBeDisabled();
});
