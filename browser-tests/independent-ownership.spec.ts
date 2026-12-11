import { expect, test } from '@playwright/test';

test('runs React, Vue, Svelte and Ember adapters in one FMR runtime', async ({ page }) => {
  await page.goto('/browser-tests/fixtures/independent-ownership/index.html');

  await expect(page.getByRole('status')).toHaveText('Independent application artifacts loaded');

  const versions = await page.evaluate(() => window.fmrIndependentVersions);

  expect(versions).toEqual({
    react18: '18.3.1',
    react19: '19.3.1',
    vue34: '3.4.38',
    vue35: '3.5.47',
    svelte50: '5.0.0',
    svelte560: '5.60.2',
    ember: 'structural-fixture',
  });

  await page.getByRole('button', { name: 'Activate all applications' }).click();

  const react18 = page.getByTestId('react18-slot');
  const react19 = page.getByTestId('react19-slot');
  const vue34 = page.getByTestId('vue34-slot');
  const vue35 = page.getByTestId('vue35-slot');
  const svelte50 = page.getByTestId('svelte50-slot');
  const svelte560 = page.getByTestId('svelte560-slot');
  const ember = page.getByTestId('ember-slot');

  await expect(react18.getByTestId('react18-root')).toContainText(
    'React 18.3.1 · independent application A',
  );
  await expect(react19.getByTestId('react19-root')).toContainText(
    'React 19.3.1 · independent application B',
  );
  await expect(vue34.getByTestId('vue34-root')).toContainText(
    'Vue 3.4.38 · independent application C',
  );
  await expect(vue35.getByTestId('vue35-root')).toContainText(
    'Vue 3.5.47 · independent application D',
  );
  await expect(svelte50.getByTestId('svelte50-root')).toContainText(
    'Svelte 5.0.0 · independent application E',
  );
  await expect(svelte560.getByTestId('svelte5-root')).toContainText(
    'Svelte 5.60.2 · independent application F',
  );
  await expect(ember.getByTestId('ember-root')).toContainText(
    'Ember adapter · independent application G',
  );
  await expect(page.getByRole('status')).toHaveText(
    'Seven independently bundled applications active in one FMR runtime',
  );

  await react18.getByRole('button', { name: 'React 18 count 0' }).click();
  await react19.getByRole('button', { name: 'React 19 count 0' }).click();
  await vue34.getByRole('button', { name: 'Vue 3.4 count 0' }).click();
  await vue35.getByRole('button', { name: 'Vue 3.5 count 0' }).click();
  await svelte50.getByRole('button', { name: 'Svelte 5.0 count 0' }).click();
  await svelte560.getByRole('button', { name: 'Svelte 5.60 count 0' }).click();
  await ember.getByTestId('ember-count').click();

  await expect(react18.getByRole('button', { name: 'React 18 count 1' })).toBeVisible();
  await expect(react19.getByRole('button', { name: 'React 19 count 1' })).toBeVisible();
  await expect(vue34.getByRole('button', { name: 'Vue 3.4 count 1' })).toBeVisible();
  await expect(vue35.getByRole('button', { name: 'Vue 3.5 count 1' })).toBeVisible();
  await expect(svelte50.getByRole('button', { name: 'Svelte 5.0 count 1' })).toBeVisible();
  await expect(svelte560.getByRole('button', { name: 'Svelte 5.60 count 1' })).toBeVisible();
  await expect(ember.getByRole('button', { name: 'Ember adapter count 1' })).toBeVisible();

  await page.getByRole('button', { name: 'Shutdown all applications' }).click();

  await expect(react18.locator('[data-fmr-react-root]')).toHaveCount(0);
  await expect(react19.locator('[data-fmr-react-root]')).toHaveCount(0);
  await expect(vue34.locator('[data-fmr-vue-root]')).toHaveCount(0);
  await expect(vue35.locator('[data-fmr-vue-root]')).toHaveCount(0);
  await expect(svelte50.locator('[data-fmr-svelte-root]')).toHaveCount(0);
  await expect(svelte560.locator('[data-fmr-svelte-root]')).toHaveCount(0);
  await expect(ember.locator('[data-fmr-ember-root]')).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText(
    'All independently owned applications shut down',
  );
});
