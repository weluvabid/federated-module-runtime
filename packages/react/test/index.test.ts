import { describe, expect, it, vi } from 'vitest';
import type {
  LoadedModule,
  ModuleManifest,
  RuntimeContext,
} from '@federated-module-runtime/contracts';
import { createReactModuleAdapter, type ReactModuleInstance } from '../src/index.js';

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
});
