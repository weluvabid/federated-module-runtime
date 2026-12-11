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
  type SvelteModuleAdapterOptions,
} from '../src/index.js';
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

  it('unmounts a component when the synchronous flush fails after mounting', async () => {
    const flushError = new Error('flush failed');
    const componentInstance = {};
    const runtime = {
      mount: vi.fn(() => componentInstance),
      unmount: vi.fn().mockResolvedValue(undefined),
      flushSync: vi.fn(() => {
        throw flushError;
      }),
    } as unknown as SvelteModuleAdapterOptions['runtime'];
    const adapter = createSvelteModuleAdapter({ runtime });

    assertAtomicMountAdapter(adapter);
    const { target } = createFakeMountTarget();
    const instance: SvelteModuleInstance = {
      initialize: vi.fn(),
      dispose: vi.fn(),
      getComponent: vi.fn(() => component),
    };

    await expect(adapter.prepareMount(instance, target, context)).rejects.toBe(flushError);
    expect(runtime.mount).toHaveBeenCalledOnce();
    expect(runtime.unmount).toHaveBeenCalledOnce();
  });

  it('preserves flush and cleanup failures when detached-component cleanup rejects', async () => {
    const flushError = new Error('flush failed');
    const cleanupError = new Error('unmount failed');
    const componentInstance = {};
    const runtime = {
      mount: vi.fn(() => componentInstance),
      unmount: vi.fn().mockRejectedValue(cleanupError),
      flushSync: vi.fn(() => {
        throw flushError;
      }),
    } as unknown as SvelteModuleAdapterOptions['runtime'];
    const adapter = createSvelteModuleAdapter({ runtime });

    assertAtomicMountAdapter(adapter);
    const { target, element } = createFakeMountTarget();
    const instance: SvelteModuleInstance = {
      initialize: vi.fn(),
      dispose: vi.fn(),
      getComponent: vi.fn(() => component),
    };

    const failure = await Promise.resolve(adapter.prepareMount(instance, target, context)).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([flushError, cleanupError]);
    expect(runtime.unmount).toHaveBeenCalledOnce();
    expect(element.children).toHaveLength(0);
  });

  it('deduplicates concurrent abort cleanup and allows retry after unmount rejects', async () => {
    const unmountError = new Error('unmount failed');
    const runtime = {
      mount: vi.fn(() => ({})),
      unmount: vi.fn().mockRejectedValueOnce(unmountError).mockResolvedValue(undefined),
      flushSync: vi.fn(),
    } as unknown as SvelteModuleAdapterOptions['runtime'];
    const adapter = createSvelteModuleAdapter({ runtime });

    assertAtomicMountAdapter(adapter);
    const { target } = createFakeMountTarget();
    const instance: SvelteModuleInstance = {
      initialize: vi.fn(),
      dispose: vi.fn(),
      getComponent: vi.fn(() => component),
    };
    const prepared = await adapter.prepareMount(instance, target, context);
    const firstAttempt = adapter.abortMount(prepared, context);
    const concurrentAttempt = adapter.abortMount(prepared, context);

    const results = await Promise.allSettled([firstAttempt, concurrentAttempt]);

    expect(results).toEqual([
      { status: 'rejected', reason: unmountError },
      { status: 'rejected', reason: unmountError },
    ]);
    expect(runtime.unmount).toHaveBeenCalledOnce();

    await adapter.abortMount(prepared, context);
    expect(runtime.unmount).toHaveBeenCalledTimes(2);
  });
});
