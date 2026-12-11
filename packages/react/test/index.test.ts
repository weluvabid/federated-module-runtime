import { describe, expect, it, vi } from 'vitest';
import type {
  LoadedModule,
  ModuleManifest,
  RuntimeContext,
} from '@federated-module-runtime/contracts';
import { createReactModuleAdapter, type ReactModuleInstance } from '../src/index.js';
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
  adapter: { id: 'react-dom' },
  dependencies: [],
};

const context = { moduleId: manifest.id } as RuntimeContext;

function createAdapter(id = 'react-dom') {
  return createReactModuleAdapter({
    id,
    runtime: {
      createRoot: () => ({ render() {}, unmount() {} }),
      flushSync<T>(callback: () => T): T {
        return callback();
      },
    },
  });
}

function loaded(value: unknown): LoadedModule {
  return { manifest, value };
}

describe('React DOM adapter', () => {
  it('exposes atomic mount capabilities and instantiates the module lifecycle', async () => {
    const adapter = createAdapter();
    const instance: ReactModuleInstance = {
      initialize: vi.fn(),
      dispose: vi.fn(),
      render: vi.fn(() => null),
    };
    const factory = vi.fn(() => instance);
    const namespace = { createFMRModule: factory };

    expect(adapter.id).toBe('react-dom');
    expect(adapter.contractVersion).toBe(1);
    expect(adapter.capabilities).toEqual({ mount: true, atomicReplacement: true });
    await expect(adapter.instantiate(loaded(namespace), context)).resolves.toBe(instance);
    expect(factory).toHaveBeenCalledWith(context);
  });

  it('supports distinct adapter identities for independently owned React runtimes', () => {
    expect(createAdapter('react-dom-18').id).toBe('react-dom-18');
    expect(createAdapter('react-dom-19').id).toBe('react-dom-19');
  });

  it('rejects namespaces without the module factory', async () => {
    const adapter = createAdapter();

    await expect(adapter.instantiate(loaded({}), context)).rejects.toThrow(
      'must export createFMRModule',
    );
    await expect(adapter.instantiate(loaded(null), context)).rejects.toThrow(
      'namespace must be an object',
    );
  });

  it('rejects factories that do not return the complete lifecycle contract', async () => {
    const adapter = createAdapter();

    await expect(
      adapter.instantiate(
        loaded({ createFMRModule: () => ({ initialize() {}, dispose() {} }) }),
        context,
      ),
    ).rejects.toThrow('with render(context)');
    await expect(
      adapter.instantiate(loaded({ createFMRModule: () => null }), context),
    ).rejects.toThrow('with render(context)');
  });

  it('unmounts a detached root when synchronous rendering fails', async () => {
    const renderError = new Error('render failed');
    const root = {
      render: vi.fn(() => {
        throw renderError;
      }),
      unmount: vi.fn(),
    };
    const adapter = createReactModuleAdapter({
      runtime: {
        createRoot: vi.fn(() => root),
        flushSync<T>(callback: () => T): T {
          return callback();
        },
      },
    });

    assertAtomicMountAdapter(adapter);
    const { target } = createFakeMountTarget();
    const instance: ReactModuleInstance = {
      initialize: vi.fn(),
      dispose: vi.fn(),
      render: vi.fn(() => null),
    };

    await expect(adapter.prepareMount(instance, target, context)).rejects.toBe(renderError);
    expect(root.render).toHaveBeenCalledOnce();
    expect(root.unmount).toHaveBeenCalledOnce();
  });

  it('preserves render and cleanup failures when detached-root cleanup also throws', async () => {
    const renderError = new Error('render failed');
    const cleanupError = new Error('unmount failed');
    const root = {
      render: vi.fn(() => {
        throw renderError;
      }),
      unmount: vi.fn(() => {
        throw cleanupError;
      }),
    };
    const adapter = createReactModuleAdapter({
      runtime: {
        createRoot: vi.fn(() => root),
        flushSync<T>(callback: () => T): T {
          return callback();
        },
      },
    });

    assertAtomicMountAdapter(adapter);
    const { target, element } = createFakeMountTarget();
    const instance: ReactModuleInstance = {
      initialize: vi.fn(),
      dispose: vi.fn(),
      render: vi.fn(() => null),
    };

    const failure = await Promise.resolve(adapter.prepareMount(instance, target, context)).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([renderError, cleanupError]);
    expect(root.unmount).toHaveBeenCalledOnce();
    expect(element.children).toHaveLength(0);
  });

  it('retains prepared-root ownership when abort cleanup fails and permits retry', async () => {
    const root = {
      render: vi.fn(),
      unmount: vi.fn().mockImplementationOnce(() => {
        throw new Error('unmount failed');
      }),
    };
    const adapter = createReactModuleAdapter({
      runtime: {
        createRoot: vi.fn(() => root),
        flushSync<T>(callback: () => T): T {
          return callback();
        },
      },
    });

    assertAtomicMountAdapter(adapter);
    const { target } = createFakeMountTarget();
    const instance: ReactModuleInstance = {
      initialize: vi.fn(),
      dispose: vi.fn(),
      render: vi.fn(() => null),
    };
    const prepared = await adapter.prepareMount(instance, target, context);

    expect(() => adapter.abortMount(prepared, context)).toThrow('unmount failed');
    expect(() => adapter.abortMount(prepared, context)).not.toThrow();
    expect(root.unmount).toHaveBeenCalledTimes(2);
  });
});
