import { describe, expect, it, vi } from 'vitest';
import type {
  LoadedModule,
  ModuleManifest,
  RuntimeContext,
} from '@federated-module-runtime/contracts';
import * as VueRuntime from 'vue';
import type { Component } from 'vue';
import { createVueModuleAdapter, type VueModuleInstance } from '../src/index.js';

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
});
