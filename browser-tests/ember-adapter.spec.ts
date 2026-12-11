import { expect, test } from '@playwright/test';

test('boots, replaces and destroys Ember application instances through the FMR lifecycle', async ({
  page,
}) => {
  await page.goto('/browser-tests/fixtures/ember/index.html');

  await expect(page.getByRole('status')).toHaveText('Ember runtime ready');

  const mount = page.getByTestId('module-slot');

  await page.getByRole('button', { name: 'Activate Ember catalog v1' }).click();

  await expect(mount.getByTestId('ember-module-root')).toHaveText('Ember catalog · release 1');
  await expect(page.getByRole('status')).toHaveText('Ember catalog v1 active');
  await expect(mount.locator('[data-fmr-ember-root]')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => window.fmrEmberCounters?.visited)).toBe(1);
  await expect
    .poll(() => page.evaluate(() => window.fmrEmberCounters?.visitedWhileDetached))
    .toBe(1);

  await page.getByRole('button', { name: 'Attempt failed Ember replacement' }).click();

  await expect(page.getByRole('status')).toContainText('failed');
  await expect(mount.getByTestId('ember-module-root')).toHaveText('Ember catalog · release 1');
  await expect(mount.locator('[data-fmr-ember-root]')).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => window.fmrEmberCounters?.destroyedApplications))
    .toBe(1);

  await page.getByRole('button', { name: 'Replace with Ember v2' }).click();

  await expect(mount.getByTestId('ember-module-root')).toHaveText('Ember catalog · release 2');
  await expect(page.getByRole('status')).toHaveText('Ember catalog v2 active');
  await expect(mount.locator('[data-fmr-ember-root]')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => window.fmrEmberCounters?.destroyedInstances)).toBe(1);
  await expect
    .poll(() => page.evaluate(() => window.fmrEmberCounters?.destroyedApplications))
    .toBe(2);

  await page.getByRole('button', { name: 'Shutdown Ember runtime' }).click();

  await expect(mount.locator('[data-fmr-ember-root]')).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText('Ember runtime shut down');
  await expect.poll(() => page.evaluate(() => window.fmrEmberCounters?.destroyedInstances)).toBe(2);
  await expect
    .poll(() => page.evaluate(() => window.fmrEmberCounters?.destroyedApplications))
    .toBe(3);
  await expect.poll(() => page.evaluate(() => window.fmrEmberCounters?.runLoopCalls)).toBe(5);
});
