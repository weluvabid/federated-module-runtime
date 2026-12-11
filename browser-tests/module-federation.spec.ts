import { expect, test } from '@playwright/test';

test('loads, replaces and disposes modules from a real Webpack 5 remote container', async ({
  page,
}) => {
  const remoteResponses: string[] = [];

  page.on('response', (response) => {
    const pathname = new URL(response.url()).pathname;

    if (pathname.startsWith('/.browser-test/module-federation/') && pathname.endsWith('.js')) {
      remoteResponses.push(pathname);
    }
  });

  await page.goto('/browser-tests/fixtures/module-federation/index.html');

  await expect(page.getByRole('status')).toHaveText('Runtime ready');

  await page.getByRole('button', { name: 'Activate catalog v1' }).click();

  const mount = page.getByTestId('module-slot');

  await expect(mount.getByTestId('module-root')).toHaveAttribute('data-artifact', 'catalog-v1');
  await expect(mount).toContainText('Catalog module · release 1');
  await expect(mount).toContainText('Shared provider · host');
  await expect(page.getByRole('status')).toHaveText('Catalog v1 active');
  await expect(page.getByRole('status')).toHaveAttribute('data-share-scope-initialized', 'true');

  await page.getByRole('button', { name: 'Replace with v2' }).click();

  await expect(mount.getByTestId('module-root')).toHaveAttribute('data-artifact', 'catalog-v2');
  await expect(mount).toContainText('Catalog module · release 2');
  await expect(mount).toContainText('Shared provider · host');
  await expect(mount.locator('[data-testid="module-root"]')).toHaveCount(1);
  await expect(page.getByRole('status')).toHaveText('Catalog v2 active');

  await page.getByRole('button', { name: 'Shutdown runtime' }).click();

  await expect(mount.locator('[data-testid="module-root"]')).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText('Runtime shut down');

  expect(remoteResponses).toContain('/.browser-test/module-federation/remoteEntry.js');
  expect(
    remoteResponses.some(
      (pathname) => pathname !== '/.browser-test/module-federation/remoteEntry.js',
    ),
  ).toBe(true);
});
