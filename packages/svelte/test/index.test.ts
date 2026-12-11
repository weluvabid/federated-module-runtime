import { describe, expect, it, vi } from 'vitest';
import type {
  LoadedModule,
  ModuleManifest,
  RuntimeContext,
} from '@federated-module-runtime/contracts';
import * as SvelteRuntime from 'svelte';
import {
  createSvelteModuleAdapter,
  type SvelteComponentDefinition,
  type SvelteModuleInstance,
} from '../src/index.js';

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
  adapter: { id: 'svelte-dom' },
  dependencies: [],
};

const context = { moduleId: manifest.id } as RuntimeContext;

function loaded(value: unknown): LoadedModule {
  return { manifest, value };
}

const component: SvelteComponentDefinition = () => ({});

describe('Svelte DOM adapter', () => {
  it('exposes atomic mount capabilities and instantiates the module lifecycle', async () => {
    const adapter = createSvelteModuleAdapter({ runtime: SvelteRuntime });
    const instance: SvelteModuleInstance = {
      initialize: vi.fn(),
      dispose: vi.fn(),
      getComponent: vi.fn(() => component),
    };
    const factory = vi.fn(() => instance);
    const namespace = { createFMRModule: factory };

    expect(adapter.id).toBe('svelte-dom');
    expect(adapter.contractVersion).toBe(1);
    expect(adapter.capabilities).toEqual({ mount: true, atomicReplacement: true });
    await expect(adapter.instantiate(loaded(namespace), context)).resolves.toBe(instance);
    expect(factory).toHaveBeenCalledWith(context);
  });

  it('supports distinct adapter identities backed by explicitly supplied Svelte runtimes', () => {
    const first = createSvelteModuleAdapter({ id: 'svelte-5-app-a', runtime: SvelteRuntime });
    const second = createSvelteModuleAdapter({ id: 'svelte-5-app-b', runtime: SvelteRuntime });

    expect(first.id).toBe('svelte-5-app-a');
    expect(second.id).toBe('svelte-5-app-b');
    expect(() => createSvelteModuleAdapter({ runtime: undefined as never })).toThrow(
      'requires a Svelte runtime',
    );
    expect(() => createSvelteModuleAdapter({ id: '  ', runtime: SvelteRuntime })).toThrow(
      'id must be a non-empty string',
    );
  });

  it('rejects namespaces without the module factory', async () => {
    const adapter = createSvelteModuleAdapter({ runtime: SvelteRuntime });

    await expect(adapter.instantiate(loaded({}), context)).rejects.toThrow(
      'must export createFMRModule',
    );
    await expect(adapter.instantiate(loaded(null), context)).rejects.toThrow(
      'namespace must be an object',
    );
  });

  it('rejects factories that do not return the complete lifecycle contract', async () => {
    const adapter = createSvelteModuleAdapter({ runtime: SvelteRuntime });

    await expect(
      adapter.instantiate(
        loaded({ createFMRModule: () => ({ initialize() {}, dispose() {} }) }),
        context,
      ),
    ).rejects.toThrow('getComponent(context)');
    await expect(
      adapter.instantiate(loaded({ createFMRModule: () => null }), context),
    ).rejects.toThrow('getComponent(context)');
  });
});
