import { expect, test } from '@playwright/test';

test('coordinates React, Vue and Svelte activation, replacement and shutdown', async ({ page }) => {
  await page.goto('/examples/vite-demo/dist/index.html');

  await expect(page.locator('head style[data-fmr-inline-css]')).toHaveCount(1);
  await expect(page.locator('head link[rel="stylesheet"]')).toHaveCount(0);
  await expect(page.locator('#runtime-status')).toHaveText('Ready to activate');
  await expect(page.locator('.module-placeholder')).toHaveCount(3);
  await expect(page.locator('#react-placeholder')).toBeVisible();
  await expect(page.locator('#vue-placeholder')).toBeVisible();
  await expect(page.locator('#svelte-placeholder')).toBeVisible();

  await page.getByRole('button', { name: 'Activate all modules' }).click();

  const react = page.locator('#react-target [data-framework="react"]');
  const vue = page.locator('#vue-target [data-framework="vue"]');
  const svelte = page.locator('#svelte-target [data-framework="svelte"]');

  await expect(react).toContainText('REACT / RELEASE 1');
  await expect(vue).toContainText('VUE / INDEPENDENT MODULE');
  await expect(page.locator('#vue-placeholder')).toBeHidden();
  await expect(svelte).toContainText('SVELTE 5 / INDEPENDENT MODULE');
  await expect(page.locator('#react-placeholder')).toBeHidden();
  await expect(page.locator('#vue-placeholder')).toBeHidden();
  await expect(page.locator('#svelte-placeholder')).toBeHidden();
  await expect(page.locator('#runtime-status')).toContainText(
    'All three framework modules are active',
  );

  await react.getByRole('button', { name: 'Increment local state' }).click();
  await vue.getByRole('button', { name: 'Add activity' }).click();
  await svelte.getByRole('button', { name: 'Add insight' }).click();

  await expect(react.locator('.module-value')).toHaveText('1');
  await expect(vue.locator('.module-value')).toHaveText('4');
  await expect(svelte.locator('.module-value')).toHaveText('6');

  await page.getByRole('button', { name: 'Replace React with v2' }).click();

  await expect(react).toContainText('REACT / RELEASE 2');
  await expect(react.locator('.module-value')).toHaveText('0');
  await expect(vue.locator('.module-value')).toHaveText('4');
  await expect(svelte.locator('.module-value')).toHaveText('6');
  await expect(page.locator('#runtime-status')).toContainText(
    'Vue and Svelte kept their active generations',
  );
  await expect(page.locator('#runtime-events')).toContainText('replace');
  await expect(page.locator('#event-count')).not.toHaveText('0 / 0 events');

  const eventCards = page.locator('#runtime-events > article.event-card');

  await expect(eventCards.first()).toBeVisible();
  expect(await eventCards.count()).toBeGreaterThan(1);
  await expect(page.locator('#runtime-events')).not.toHaveClass(/timeline/);
  await expect(eventCards.first()).toContainText('Inspect event details');

  await page.locator('#event-filter').selectOption('mount');
  await expect(page.locator('#event-count')).toHaveText(/^[0-9]+ \/ [0-9]+ events$/);
  await expect(page.locator('#runtime-events')).toContainText('mount');
  await page.locator('#event-filter').selectOption('replace');
  await expect(page.locator('#runtime-events')).toContainText('replace');
  await page.locator('#event-filter').selectOption('all');

  await page.getByRole('button', { name: 'Restore React v1' }).click();

  await expect(react).toContainText('REACT / RELEASE 1');
  await expect(vue.locator('.module-value')).toHaveText('4');
  await expect(svelte.locator('.module-value')).toHaveText('6');

  await page.getByRole('button', { name: 'Shutdown' }).click();

  await expect(page.locator('#react-target [data-framework]')).toHaveCount(0);
  await expect(page.locator('#vue-target [data-framework]')).toHaveCount(0);
  await expect(page.locator('#svelte-target [data-framework]')).toHaveCount(0);
  await expect(page.locator('#runtime-status')).toHaveText('Ready to activate');
  await expect(page.getByRole('button', { name: 'Activate all modules' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Replace React with v2' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Shutdown' })).toBeDisabled();
  await expect(page.locator('#event-count')).toHaveText('0 / 0 events');
  await expect(page.locator('#event-filter')).toHaveValue('all');
  await expect(page.locator('#react-version')).toHaveText('inactive');
  await expect(page.locator('#vue-version')).toHaveText('inactive');
  await expect(page.locator('#svelte-version')).toHaveText('inactive');
  await expect(page.getByRole('button', { name: 'Restart runtime' })).toHaveCount(0);
});

test('activates, disposes and reactivates one framework without disturbing other slots', async ({
  page,
}) => {
  await page.goto('/examples/vite-demo/dist/index.html');

  await page.locator('#vue-activate').click();
  const vue = page.locator('#vue-target [data-framework="vue"]');

  await expect(vue).toContainText('VUE / INDEPENDENT MODULE');
  await expect(page.locator('#vue-placeholder')).toBeHidden();
  await expect(vue.locator('.module-value')).toHaveText('3');
  await expect(page.locator('#react-target [data-framework]')).toHaveCount(0);
  await expect(page.locator('#svelte-target [data-framework]')).toHaveCount(0);

  await vue.getByRole('button', { name: 'Add activity' }).click();
  await expect(vue.locator('.module-value')).toHaveText('4');

  await page.locator('#vue-dispose').click();
  await expect(page.locator('#vue-target [data-framework]')).toHaveCount(0);
  await expect(page.locator('#vue-placeholder')).toBeVisible();
  await expect(page.locator('#runtime-events')).toContainText('dispose');

  await page.locator('#vue-activate').click();
  await expect(page.locator('#vue-target [data-framework="vue"] .module-value')).toHaveText('3');
  await expect(page.locator('#vue-version')).toContainText('gen 2');

  await page.getByRole('button', { name: 'Shutdown' }).click();
  await expect(page.locator('#runtime-status')).toHaveText('Ready to activate');
});

test('activate all preserves independently mounted modules and keeps React replacement atomic', async ({
  page,
}) => {
  await page.goto('/examples/vite-demo/dist/index.html');

  await page.locator('#react-activate').click();
  const react = page.locator('#react-target [data-framework="react"]');

  await expect(react).toContainText('REACT / RELEASE 1');

  await page.getByRole('button', { name: 'Activate all modules' }).click();

  await expect(react).toContainText('REACT / RELEASE 1');
  await expect(page.locator('#vue-target [data-framework="vue"]')).toHaveCount(1);
  await expect(page.locator('#svelte-target [data-framework="svelte"]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Replace React with v2' }).click();
  await expect(page.locator('#react-target [data-framework="react"]')).toContainText(
    'REACT / RELEASE 2',
  );
  await expect(page.locator('#vue-target [data-framework="vue"]')).toHaveCount(1);
  await expect(page.locator('#svelte-target [data-framework="svelte"]')).toHaveCount(1);

  await page.locator('#event-filter').selectOption('mount');
  await expect(page.locator('#event-count')).toHaveText(/^[0-9]+ \/ [0-9]+ events$/);
  await page.locator('#event-filter').selectOption('replace');
  await expect(page.locator('#event-count')).toHaveText(/^[0-9]+ \/ [0-9]+ events$/);
});
