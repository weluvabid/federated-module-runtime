import { expect, test } from '@playwright/test';

test('resolves import-map and absolute specifiers to the same native ESM module', async ({
  page,
}) => {
  const moduleRequests: string[] = [];

  page.on('request', (request) => {
    if (request.url().includes('/browser-tests/fixtures/native-esm/modules/catalog-v1.js')) {
      moduleRequests.push(request.url());
    }
  });

  await page.goto('/browser-tests/fixtures/native-esm/index.html');

  const result = await page.evaluate(async () => {
    const mappedSpecifier = 'fmr-catalog/catalog-v1.js';
    const absoluteSpecifier = new URL(
      '/browser-tests/fixtures/native-esm/modules/catalog-v1.js',
      window.location.href,
    ).href;
    const [mapped, absolute] = await Promise.all([
      import(mappedSpecifier),
      import(absoluteSpecifier),
    ]);

    return {
      sameNamespace: mapped === absolute,
      exports: Object.keys(mapped).sort(),
      factoryType: typeof mapped.createFMRModule,
    };
  });

  expect(result).toEqual({
    sameNamespace: true,
    exports: ['createFMRModule'],
    factoryType: 'function',
  });
  expect(moduleRequests).toHaveLength(1);
});
