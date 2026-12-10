import { describe, expect, it, vi } from 'vitest';
import type { LoadRequest, ModuleManifest } from '@federated-module-runtime/contracts';
import { createESMModuleLoader } from '../src/index.js';

const manifest: ModuleManifest = Object.freeze({
  manifestVersion: 1,
  contractVersion: 1,
  id: 'commerce.catalog',
  version: Object.freeze({ major: 1, minor: 2, patch: 3 }),
  artifact: Object.freeze({
    id: 'catalog-build-1',
    integrity: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  }),
  loader: Object.freeze({ id: 'native-esm' }),
  adapter: Object.freeze({ id: 'headless' }),
  dependencies: Object.freeze([]),
});

const request: LoadRequest = Object.freeze({
  manifest,
  operationId: 'operation-1',
  generation: 7,
});

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;

  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return { promise, resolve, reject };
}

describe('native ESM module loader', () => {
  it('resolves an artifact and returns its namespace with the requested manifest', async () => {
    const namespace = Object.freeze({ createFMRModule: vi.fn() });
    const resolve = vi.fn(() => 'https://cdn.example.test/catalog.v7.js');
    const importModule = vi.fn(async () => namespace);
    const loader = createESMModuleLoader({ resolve, importModule });
    const controller = new AbortController();

    const loaded = await loader.load(request, controller.signal);

    expect(loader.id).toBe('native-esm');
    expect(loader.contractVersion).toBe(1);
    expect(resolve).toHaveBeenCalledOnce();
    expect(resolve).toHaveBeenCalledWith(request, controller.signal);
    expect(importModule).toHaveBeenCalledOnce();
    expect(importModule).toHaveBeenCalledWith('https://cdn.example.test/catalog.v7.js');
    expect(loaded).toEqual({ manifest, value: namespace });
    expect(Object.isFrozen(loaded)).toBe(true);
  });

  it('normalizes URL results to absolute href strings', async () => {
    const importModule = vi.fn(async () => Object.freeze({ value: 42 }));
    const loader = createESMModuleLoader({
      resolve: () => new URL('https://cdn.example.test/catalog.js'),
      importModule,
    });

    await loader.load(request, new AbortController().signal);

    expect(importModule).toHaveBeenCalledWith('https://cdn.example.test/catalog.js');
  });

  it('uses the platform native import() when no import override is supplied', async () => {
    const loader = createESMModuleLoader({
      resolve: () => 'data:text/javascript,export%20const%20answer%20%3D%2042',
    });

    const loaded = await loader.load(request, new AbortController().signal);

    expect(loaded.value).toMatchObject({ answer: 42 });
  });

  it('rejects before resolving when the operation is already aborted', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelled before resolution');
    const resolve = vi.fn(() => 'https://cdn.example.test/catalog.js');
    const importModule = vi.fn(async () => ({}));
    const loader = createESMModuleLoader({ resolve, importModule });

    controller.abort(reason);

    await expect(loader.load(request, controller.signal)).rejects.toBe(reason);
    expect(resolve).not.toHaveBeenCalled();
    expect(importModule).not.toHaveBeenCalled();
  });

  it('does not import when cancellation occurs during asynchronous resolution', async () => {
    const controller = new AbortController();
    const resolution = deferred<string>();
    const reason = new Error('cancelled during resolution');
    const importModule = vi.fn(async () => ({}));
    const loader = createESMModuleLoader({
      resolve: () => resolution.promise,
      importModule,
    });

    const loading = loader.load(request, controller.signal);

    controller.abort(reason);
    resolution.resolve('https://cdn.example.test/catalog.js');

    await expect(loading).rejects.toBe(reason);
    expect(importModule).not.toHaveBeenCalled();
  });

  it('does not publish a namespace when cancellation occurs during native import', async () => {
    const controller = new AbortController();
    const acquisition = deferred<unknown>();
    const reason = new Error('cancelled during import');
    const importModule = vi.fn(() => acquisition.promise);
    const loader = createESMModuleLoader({
      resolve: () => 'https://cdn.example.test/catalog.js',
      importModule,
    });

    const loading = loader.load(request, controller.signal);

    await Promise.resolve();
    controller.abort(reason);
    acquisition.resolve(Object.freeze({ createFMRModule: vi.fn() }));

    await expect(loading).rejects.toBe(reason);
    expect(importModule).toHaveBeenCalledOnce();
  });

  it('propagates resolver failures without attempting import', async () => {
    const failure = new Error('resolver unavailable');
    const importModule = vi.fn(async () => ({}));
    const loader = createESMModuleLoader({
      resolve: () => Promise.reject(failure),
      importModule,
    });

    await expect(loader.load(request, new AbortController().signal)).rejects.toBe(failure);
    expect(importModule).not.toHaveBeenCalled();
  });

  it('propagates native import failures', async () => {
    const failure = new Error('module evaluation failed');
    const loader = createESMModuleLoader({
      resolve: () => 'https://cdn.example.test/catalog.js',
      importModule: () => Promise.reject(failure),
    });

    await expect(loader.load(request, new AbortController().signal)).rejects.toBe(failure);
  });

  it('rejects empty specifiers and non-namespace import results', async () => {
    const emptySpecifier = createESMModuleLoader({
      resolve: () => '   ',
      importModule: vi.fn(async () => ({})),
    });
    const invalidNamespace = createESMModuleLoader({
      resolve: () => 'https://cdn.example.test/catalog.js',
      importModule: vi.fn(async () => null),
    });

    await expect(emptySpecifier.load(request, new AbortController().signal)).rejects.toThrow(
      'non-empty module specifier',
    );
    await expect(invalidNamespace.load(request, new AbortController().signal)).rejects.toThrow(
      'module namespace object',
    );
  });

  it('validates its construction options', () => {
    expect(() => createESMModuleLoader({ resolve: undefined } as never)).toThrow(
      'requires a resolve(request) function',
    );
    expect(() =>
      createESMModuleLoader({
        resolve: () => 'https://cdn.example.test/catalog.js',
        importModule: null,
      } as never),
    ).toThrow('importModule must be a function');
  });
});
