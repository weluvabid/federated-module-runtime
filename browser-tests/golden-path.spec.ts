import { expect, test } from '@playwright/test';

test('coordinates React, Vue and Svelte activation, replacement and shutdown', async ({ page }) => {
  await page.goto('/examples/vite-demo/dist/index.html');

  await expect(page.getByRole('status')).toHaveText('Ready to activate');

  await page.getByRole('button', { name: 'Activate all modules' }).click();

  const react = page.locator('#react-target [data-framework="react"]');
  const vue = page.locator('#vue-target [data-framework="vue"]');
  const svelte = page.locator('#svelte-target [data-framework="svelte"]');

  await expect(react).toContainText('REACT / RELEASE 1');
  await expect(vue).toContainText('VUE / INDEPENDENT MODULE');
  await expect(svelte).toContainText('SVELTE 5 / INDEPENDENT MODULE');
  await expect(page.getByRole('status')).toContainText('Three framework modules are active');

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
  await expect(page.getByRole('status')).toContainText(
    'Vue and Svelte kept their active generations',
  );
  await expect(page.locator('#runtime-events')).toContainText('replace');

  await page.getByRole('button', { name: 'Restore React v1' }).click();

  await expect(react).toContainText('REACT / RELEASE 1');
  await expect(vue.locator('.module-value')).toHaveText('4');
  await expect(svelte.locator('.module-value')).toHaveText('6');

  await page.getByRole('button', { name: 'Shutdown' }).click();

  await expect(page.locator('#react-target [data-framework]')).toHaveCount(0);
  await expect(page.locator('#vue-target [data-framework]')).toHaveCount(0);
  await expect(page.locator('#svelte-target [data-framework]')).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText(
    'Runtime shut down. All module generations released.',
  );
  await expect(page.getByRole('button', { name: 'Activate all modules' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Replace React with v2' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Shutdown' })).toBeDisabled();
});
