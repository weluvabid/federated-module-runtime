import { describe, expect, it, vi } from 'vitest';
import type {
  LoadedModule,
  ModuleManifest,
  RuntimeContext,
} from '@federated-module-runtime/contracts';
import * as VueRuntime from 'vue';
import type { Component } from 'vue';
import { createVueModuleAdapter, type VueModuleInstance } from '../src/index.js';
import { assertAtomicMountAdapter, createFakeMountTarget } from '../../../test/fake-dom.js';

const manifest: ModuleManifest = {
  manifestVersion: 1,
  contractVersion: 1,
  id: 'commerce.catalog',
  version: { major: 1, minor: 0, patch: 0 },
  artifact: {
    id: 'catalog-build-1',
    integrity: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  },
  loader: { id: 'test-loader' },
  adapter: { id: 'vue-dom' },
  dependencies: [],
};

const context = { moduleId: manifest.id } as RuntimeContext;

function loaded(value: unknown): LoadedModule {
  return { manifest, value };
}

const component: Component = { name: 'CatalogRoot' };

describe('Vue DOM adapter', () => {
  it('exposes atomic mount capabilities and instantiates the module lifecycle', async () => {
    const adapter = createVueModuleAdapter({ runtime: VueRuntime });
    const instance: VueModuleInstance = {
      initialize: vi.fn(),
      dispose: vi.fn(),
      getRootComponent: vi.fn(() => component),
    };
    const factory = vi.fn(() => instance);
    const namespace = { createFMRModule: factory };

    expect(adapter.id).toBe('vue-dom');
    expect(adapter.contractVersion).toBe(1);
    expect(adapter.capabilities).toEqual({ mount: true, atomicReplacement: true });
    await expect(adapter.instantiate(loaded(namespace), context)).resolves.toBe(instance);
    expect(factory).toHaveBeenCalledWith(context);
  });

  it('supports distinct adapter identities backed by explicitly supplied Vue runtimes', () => {
    const first = createVueModuleAdapter({ id: 'vue-3-app-a', runtime: VueRuntime });
    const second = createVueModuleAdapter({ id: 'vue-3-app-b', runtime: VueRuntime });

    expect(first.id).toBe('vue-3-app-a');
    expect(second.id).toBe('vue-3-app-b');
    expect(() => createVueModuleAdapter({ runtime: undefined as never })).toThrow(
      'requires a Vue runtime with createApp()',
    );
    expect(() => createVueModuleAdapter({ id: '  ', runtime: VueRuntime })).toThrow(
      'id must be a non-empty string',
    );
  });

  it('rejects namespaces without the module factory', async () => {
    const adapter = createVueModuleAdapter({ runtime: VueRuntime });

    await expect(adapter.instantiate(loaded({}), context)).rejects.toThrow(
      'must export createFMRModule',
    );
    await expect(adapter.instantiate(loaded(null), context)).rejects.toThrow(
      'namespace must be an object',
    );
  });

  it('rejects factories that do not return the complete lifecycle contract', async () => {
    const adapter = createVueModuleAdapter({ runtime: VueRuntime });

    await expect(
      adapter.instantiate(
        loaded({ createFMRModule: () => ({ initialize() {}, dispose() {} }) }),
        context,
      ),
    ).rejects.toThrow('getRootComponent(context)');
    await expect(
      adapter.instantiate(loaded({ createFMRModule: () => null }), context),
    ).rejects.toThrow('getRootComponent(context)');
  });

  it('unmounts a partially mounted app when Vue mount throws', async () => {
    const mountError = new Error('mount failed');
    const app = {
      mount: vi.fn(() => {
        throw mountError;
      }),
      unmount: vi.fn(),
    };
    const adapter = createVueModuleAdapter({
      runtime: { createApp: vi.fn(() => app) } as unknown as typeof VueRuntime,
    });

    assertAtomicMountAdapter(adapter);
    const { target } = createFakeMountTarget();
    const instance: VueModuleInstance = {
      initialize: vi.fn(),
      dispose: vi.fn(),
      getRootComponent: vi.fn(() => component),
    };

    await expect(adapter.prepareMount(instance, target, context)).rejects.toBe(mountError);
    expect(app.mount).toHaveBeenCalledOnce();
    expect(app.unmount).toHaveBeenCalledOnce();
  });

  it('preserves mount and cleanup failures when detached-app cleanup also throws', async () => {
    const mountError = new Error('mount failed');
    const cleanupError = new Error('unmount failed');
    const app = {
      mount: vi.fn(() => {
        throw mountError;
      }),
      unmount: vi.fn(() => {
        throw cleanupError;
      }),
    };
    const adapter = createVueModuleAdapter({
      runtime: { createApp: vi.fn(() => app) } as unknown as typeof VueRuntime,
    });

    assertAtomicMountAdapter(adapter);
    const { target, element } = createFakeMountTarget();
    const instance: VueModuleInstance = {
      initialize: vi.fn(),
      dispose: vi.fn(),
      getRootComponent: vi.fn(() => component),
    };

    const failure = await Promise.resolve(adapter.prepareMount(instance, target, context)).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([mountError, cleanupError]);
    expect(app.unmount).toHaveBeenCalledOnce();
    expect(element.children).toHaveLength(0);
  });

  it('retains prepared-app ownership when abort cleanup fails and permits retry', async () => {
    const app = {
      mount: vi.fn(),
      unmount: vi.fn().mockImplementationOnce(() => {
        throw new Error('unmount failed');
      }),
    };
    const adapter = createVueModuleAdapter({
      runtime: { createApp: vi.fn(() => app) } as unknown as typeof VueRuntime,
    });

    assertAtomicMountAdapter(adapter);
    const { target } = createFakeMountTarget();
    const instance: VueModuleInstance = {
      initialize: vi.fn(),
      dispose: vi.fn(),
      getRootComponent: vi.fn(() => component),
    };
    const prepared = await adapter.prepareMount(instance, target, context);

    expect(() => adapter.abortMount(prepared, context)).toThrow('unmount failed');
    expect(() => adapter.abortMount(prepared, context)).not.toThrow();
    expect(app.unmount).toHaveBeenCalledTimes(2);
  });
});
