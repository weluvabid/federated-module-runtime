import { describe, expect, it, vi } from 'vitest';
import * as integrationFacade from '../src/integrations.js';
import type {
  LoadedModule,
  ModuleAdapter,
  ModuleInstance,
  LoadRequest,
  ModuleLoader,
  ModuleManifest,
  RuntimeContext,
} from '@federated-module-runtime/contracts';
import {
  instantiateModule,
  loadModule,
  ModuleAdapterRegistry,
  ModuleLoaderRegistry,
  resolveIntegrations,
} from '../src/integrations.js';

const manifest = (): ModuleManifest => ({
  manifestVersion: 1,
  contractVersion: 1,
  id: 'commerce.catalog',
  version: { major: 2, minor: 1, patch: 0 },
  artifact: {
    id: 'catalog-build-1',
    integrity: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  },
  loader: { id: 'native-esm', options: { specifier: 'https://cdn.example.test/catalog.js' } },
  adapter: { id: 'headless' },
  dependencies: [],
});

const instance: ModuleInstance = {
  initialize: vi.fn(),
  dispose: vi.fn(),
};

const loader = (overrides: Partial<ModuleLoader> = {}): ModuleLoader => ({
  id: 'native-esm',
  contractVersion: 1,
  load: vi.fn(async (request: LoadRequest) => ({
    manifest: request.manifest,
    value: { namespace: true },
  })),
  ...overrides,
});

const adapter = (overrides: Partial<ModuleAdapter> = {}): ModuleAdapter =>
  ({
    id: 'headless',
    contractVersion: 1,
    capabilities: { mount: false, atomicReplacement: false },
    instantiate: vi.fn(async () => instance),
    ...overrides,
  }) as ModuleAdapter;

const loadRequest = () => ({
  manifest: manifest(),
  operationId: 'operation-1',
  generation: 1,
});

const runtimeContext = () =>
  ({
    signal: new AbortController().signal,
  }) as RuntimeContext;

describe('integration facade', () => {
  it('exposes only the stable integration entry points', () => {
    expect(Object.keys(integrationFacade).sort()).toEqual([
      'ModuleAdapterRegistry',
      'ModuleLoaderRegistry',
      'instantiateModule',
      'loadModule',
      'resolveIntegrations',
    ]);
  });
});

describe('integration registries', () => {
  it('registers loader and adapter implementations and resolves manifest ownership', () => {
    const loaders = new ModuleLoaderRegistry();
    const adapters = new ModuleAdapterRegistry();
    const registeredLoader = loader();
    const registeredAdapter = adapter();

    loaders.register(registeredLoader);
    adapters.register(registeredAdapter);

    expect(resolveIntegrations(manifest(), loaders, adapters)).toEqual({
      loader: registeredLoader,
      adapter: registeredAdapter,
    });
    expect(loaders.register(registeredLoader)).toBeUndefined();
    expect(adapters.register(registeredAdapter)).toBeUndefined();
  });

  it('rejects implicit replacement and guards unregister against stale owners', () => {
    const loaders = new ModuleLoaderRegistry();
    const first = loader();
    const replacement = loader();

    loaders.register(first);

    expect(() => loaders.register(replacement)).toThrowError(
      expect.objectContaining({ code: 'REGISTRY_CONFLICT', origin: 'loader' }),
    );
    expect(() => loaders.unregister('native-esm', replacement)).toThrowError(
      expect.objectContaining({ code: 'REGISTRY_CONFLICT' }),
    );
    expect(loaders.unregister('native-esm', first)).toBe(true);
    loaders.register(replacement);
    expect(loaders.get('native-esm')).toBe(replacement);
  });

  it('detects integration identity mutation after registration', () => {
    const loaders = new ModuleLoaderRegistry();
    const mutableLoader = loader() as {
      id: string;
      contractVersion: 1;
      load: ModuleLoader['load'];
    };

    loaders.register(mutableLoader);
    mutableLoader.id = 'renamed-loader';

    expect(() => loaders.get('native-esm')).toThrowError(
      expect.objectContaining({ code: 'REGISTRY_CONFLICT', origin: 'loader' }),
    );
  });

  it('rejects unsupported contract versions and malformed implementations at registration', () => {
    const loaders = new ModuleLoaderRegistry();
    const adapters = new ModuleAdapterRegistry();

    expect(() =>
      loaders.register({
        id: 'legacy-loader',
        contractVersion: 2,
        load: vi.fn(),
      }),
    ).toThrowError(
      expect.objectContaining({
        code: 'INCOMPATIBLE_INTEGRATION',
        origin: 'loader',
      }),
    );
    expect(() =>
      loaders.register({
        id: 'broken-loader',
        contractVersion: 1,
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_INTEGRATION' }));
    expect(() =>
      adapters.register({
        id: 'broken-adapter',
        contractVersion: 1,
        capabilities: { mount: false, atomicReplacement: false },
        instantiate: vi.fn(),
        prepareMount: vi.fn(),
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_INTEGRATION' }));
  });

  it('reports missing integrations with the owning module identity', () => {
    const loaders = new ModuleLoaderRegistry();
    const adapters = new ModuleAdapterRegistry();

    expect(() => resolveIntegrations(manifest(), loaders, adapters)).toThrowError(
      expect.objectContaining({
        code: 'LOADER_NOT_FOUND',
        origin: 'loader',
        moduleId: 'commerce.catalog',
      }),
    );

    loaders.register(loader());
    expect(() => resolveIntegrations(manifest(), loaders, adapters)).toThrowError(
      expect.objectContaining({
        code: 'ADAPTER_NOT_FOUND',
        origin: 'adapter',
        moduleId: 'commerce.catalog',
      }),
    );
  });

  it('validates mount capability declarations against required adapter hooks', () => {
    const adapters = new ModuleAdapterRegistry();

    expect(() =>
      adapters.register(
        adapter({
          capabilities: { mount: true, atomicReplacement: false },
        } as Partial<ModuleAdapter>),
      ),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_INTEGRATION' }));

    const mountAdapter: ModuleAdapter = {
      id: 'dom',
      contractVersion: 1,
      capabilities: { mount: true, atomicReplacement: true },
      instantiate: () => instance,
      prepareMount: () => ({ value: {} }),
      commitMount: () => ({ active: { value: {} } }),
      abortMount: () => undefined,
      releaseMount: () => undefined,
    };

    expect(() => adapters.register(mountAdapter)).not.toThrow();
  });
});

describe('loader boundary', () => {
  it('normalizes a valid loader result to the selected manifest and preserves opaque value', async () => {
    const expected = manifest();
    const loadedValue = { namespace: true };
    const registeredLoader = loader({
      load: vi.fn(async () => ({ manifest: { ...expected }, value: loadedValue })),
    });

    const result = await loadModule(
      registeredLoader,
      { ...loadRequest(), manifest: expected },
      new AbortController().signal,
    );

    expect(result).toEqual({ manifest: expected, value: loadedValue });
    expect(result.manifest).not.toBe(expected);
    expect(Object.isFrozen(result.manifest)).toBe(true);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('preserves opaque loader values without inspecting or cloning them', async () => {
    const loadedValue = new Proxy(Object.create(null) as object, {
      get() {
        throw new Error('core must not inspect loader-owned values');
      },
      ownKeys() {
        throw new Error('core must not enumerate loader-owned values');
      },
      getPrototypeOf() {
        throw new Error('core must not inspect loader-owned prototypes');
      },
    });
    const registeredLoader = loader({
      load: vi.fn(async () => ({ manifest: manifest(), value: loadedValue })),
    });

    const result = await loadModule(registeredLoader, loadRequest(), new AbortController().signal);

    expect(result.value).toBe(loadedValue);
  });

  it('rejects loader metadata that does not match the selected artifact', async () => {
    const differentArtifact = {
      ...manifest(),
      artifact: {
        id: 'different-build',
        integrity: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      },
    };
    const registeredLoader = loader({
      load: vi.fn(async () => ({ manifest: differentArtifact, value: {} })),
    });

    await expect(
      loadModule(registeredLoader, loadRequest(), new AbortController().signal),
    ).rejects.toThrowError(
      expect.objectContaining({
        code: 'INVALID_LOADER_RESULT',
        origin: 'loader',
        moduleId: 'commerce.catalog',
      }),
    );
  });

  it('attributes loader exceptions and cancellation to the loader boundary', async () => {
    const cause = new Error('network unavailable');
    const failingLoader = loader({ load: vi.fn().mockRejectedValue(cause) });

    await expect(
      loadModule(failingLoader, loadRequest(), new AbortController().signal),
    ).rejects.toThrowError(
      expect.objectContaining({
        code: 'LOAD_FAILED',
        origin: 'loader',
        cause,
      }),
    );

    const controller = new AbortController();

    controller.abort('superseded');

    await expect(loadModule(loader(), loadRequest(), controller.signal)).rejects.toThrowError(
      expect.objectContaining({ code: 'OPERATION_CANCELLED', origin: 'loader' }),
    );
  });

  it('discards a loader result that resolves after its operation is cancelled', async () => {
    const controller = new AbortController();
    const lateLoader = loader({
      load: vi.fn(async () => {
        controller.abort('superseded');

        return { manifest: manifest(), value: {} };
      }),
    });

    await expect(loadModule(lateLoader, loadRequest(), controller.signal)).rejects.toThrowError(
      expect.objectContaining({
        code: 'OPERATION_CANCELLED',
        origin: 'loader',
      }),
    );
  });

  it('rejects malformed loader output and mismatched loader ownership', async () => {
    await expect(
      loadModule(
        loader({
          load: vi.fn(async () => ({ manifest: manifest() })) as unknown as ModuleLoader['load'],
        }),
        loadRequest(),
        new AbortController().signal,
      ),
    ).rejects.toThrowError(expect.objectContaining({ code: 'INVALID_LOADER_RESULT' }));

    await expect(
      loadModule(loader({ id: 'other-loader' }), loadRequest(), new AbortController().signal),
    ).rejects.toThrowError(expect.objectContaining({ code: 'INVALID_LOADER_RESULT' }));
  });
});

describe('adapter boundary', () => {
  it('returns an adapter-created instance after validating the instance contract', async () => {
    const expectedInstance = instance;
    const registeredAdapter = adapter({
      instantiate: vi.fn(async () => expectedInstance),
    });
    const loaded: LoadedModule = { manifest: manifest(), value: { namespace: true } };

    await expect(instantiateModule(registeredAdapter, loaded, runtimeContext())).resolves.toBe(
      expectedInstance,
    );
  });

  it('attributes adapter exceptions and rejects malformed instance results', async () => {
    const cause = new Error('framework initialization failed');
    const failingAdapter = adapter({
      instantiate: vi.fn().mockRejectedValue(cause),
    });
    const loaded: LoadedModule = { manifest: manifest(), value: {} };

    await expect(instantiateModule(failingAdapter, loaded, runtimeContext())).rejects.toThrowError(
      expect.objectContaining({
        code: 'INSTANTIATION_FAILED',
        origin: 'adapter',
        cause,
      }),
    );

    await expect(
      instantiateModule(
        adapter({
          instantiate: vi.fn(async () => ({
            initialize: () => undefined,
          })) as unknown as ModuleAdapter['instantiate'],
        }),
        loaded,
        runtimeContext(),
      ),
    ).rejects.toThrowError(
      expect.objectContaining({
        code: 'INVALID_ADAPTER_RESULT',
        origin: 'adapter',
      }),
    );
  });

  it('returns an instance created during a cancellation race for runtime cleanup', async () => {
    const controller = new AbortController();
    const context = { signal: controller.signal } as RuntimeContext;
    const racingAdapter = adapter({
      instantiate: vi.fn(async () => {
        controller.abort('superseded');

        return instance;
      }),
    });

    await expect(
      instantiateModule(racingAdapter, { manifest: manifest(), value: {} }, context),
    ).resolves.toBe(instance);
    expect(context.signal.aborted).toBe(true);
  });

  it('does not invoke an adapter when instantiation is already cancelled', async () => {
    const controller = new AbortController();
    const registeredAdapter = adapter();

    controller.abort('superseded');

    await expect(
      instantiateModule(registeredAdapter, { manifest: manifest(), value: {} }, {
        signal: controller.signal,
      } as RuntimeContext),
    ).rejects.toThrowError(
      expect.objectContaining({
        code: 'OPERATION_CANCELLED',
        origin: 'adapter',
      }),
    );

    expect(registeredAdapter.instantiate).not.toHaveBeenCalled();
  });

  it('attributes an instantiation rejection after cancellation to cancellation', async () => {
    const controller = new AbortController();
    const cause = new Error('adapter stopped during cancellation');
    const racingAdapter = adapter({
      instantiate: vi.fn(async () => {
        controller.abort('superseded');
        throw cause;
      }),
    });

    await expect(
      instantiateModule(racingAdapter, { manifest: manifest(), value: {} }, {
        signal: controller.signal,
      } as RuntimeContext),
    ).rejects.toThrowError(
      expect.objectContaining({
        code: 'OPERATION_CANCELLED',
        origin: 'adapter',
        cause,
      }),
    );
  });

  it('wraps unreadable instance properties as an invalid adapter result', async () => {
    const cause = new Error('instance getter failed');
    const unreadableInstance = Object.defineProperty({ dispose: () => undefined }, 'initialize', {
      get() {
        throw cause;
      },
    });
    const registeredAdapter = adapter({
      instantiate: vi.fn(async () => unreadableInstance as unknown as ModuleInstance),
    });

    await expect(
      instantiateModule(registeredAdapter, { manifest: manifest(), value: {} }, runtimeContext()),
    ).rejects.toThrowError(
      expect.objectContaining({
        code: 'INVALID_ADAPTER_RESULT',
        origin: 'adapter',
        cause,
      }),
    );
  });

  it('passes the opaque loaded module and runtime context to the owning adapter unchanged', async () => {
    const loadedValue = new Proxy(Object.create(null) as object, {
      get() {
        throw new Error('core must not inspect adapter-owned module values');
      },
    });
    const loaded: LoadedModule = { manifest: manifest(), value: loadedValue };
    const context = runtimeContext();
    const instantiate = vi.fn<ModuleAdapter['instantiate']>(async () => instance);
    const registeredAdapter = adapter({ instantiate });

    await expect(instantiateModule(registeredAdapter, loaded, context)).resolves.toBe(instance);

    expect(instantiate).toHaveBeenCalledOnce();
    const call = instantiate.mock.calls[0];

    expect(call).toBeDefined();
    expect(call?.[0]).toBe(loaded);
    expect(call?.[1]).toBe(context);
    expect(loaded.value).toBe(loadedValue);
  });

  it('rejects adapters that do not own the manifest integration identity', async () => {
    await expect(
      instantiateModule(
        adapter({ id: 'react' }),
        { manifest: manifest(), value: {} },
        runtimeContext(),
      ),
    ).rejects.toThrowError(
      expect.objectContaining({
        code: 'INVALID_ADAPTER_RESULT',
        origin: 'adapter',
      }),
    );
  });
});
