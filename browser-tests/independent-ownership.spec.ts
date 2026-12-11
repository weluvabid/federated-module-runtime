import { expect, test } from '@playwright/test';

test('runs independent React 18, React 19 and Svelte 5 application bundles in one FMR runtime', async ({
  page,
}) => {
  await page.goto('/browser-tests/fixtures/independent-ownership/index.html');

  await expect(page.getByRole('status')).toHaveText('Independent application artifacts loaded');

  const versions = await page.evaluate(() => window.fmrIndependentVersions);

  expect(versions).toEqual({
    react18: '18.3.1',
    react19: '19.3.1',
    svelte5: '5.60.2',
  });

  await page.getByRole('button', { name: 'Activate all applications' }).click();

  const react18 = page.getByTestId('react18-slot');
  const react19 = page.getByTestId('react19-slot');
  const svelte5 = page.getByTestId('svelte5-slot');

  await expect(react18.getByTestId('react18-root')).toContainText(
    'React 18.3.1 · independent application A',
  );
  await expect(react19.getByTestId('react19-root')).toContainText(
    'React 19.3.1 · independent application B',
  );
  await expect(svelte5.getByTestId('svelte5-root')).toContainText(
    'Svelte 5 · independent application C',
  );
  await expect(page.getByRole('status')).toHaveText(
    'Three independently bundled applications active in one FMR runtime',
  );

  await react18.getByRole('button', { name: 'React 18 count 0' }).click();
  await react19.getByRole('button', { name: 'React 19 count 0' }).click();
  await svelte5.getByRole('button', { name: 'Svelte 5 count 0' }).click();

  await expect(react18.getByRole('button', { name: 'React 18 count 1' })).toBeVisible();
  await expect(react19.getByRole('button', { name: 'React 19 count 1' })).toBeVisible();
  await expect(svelte5.getByRole('button', { name: 'Svelte 5 count 1' })).toBeVisible();

  await page.getByRole('button', { name: 'Shutdown all applications' }).click();

  await expect(react18.locator('[data-fmr-react-root]')).toHaveCount(0);
  await expect(react19.locator('[data-fmr-react-root]')).toHaveCount(0);
  await expect(svelte5.locator('[data-fmr-svelte-root]')).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText(
    'All independently owned applications shut down',
  );
});
