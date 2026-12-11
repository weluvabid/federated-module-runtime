import { describe, expect, it, vi } from 'vitest';
import type {
  LoadedModule,
  ModuleManifest,
  RuntimeContext,
} from '@federated-module-runtime/contracts';
import { createEmberModuleAdapter, type EmberModuleInstance } from '../src/index.js';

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
  adapter: { id: 'ember-dom' },
  dependencies: [],
};

const context = { moduleId: manifest.id } as RuntimeContext;

function loaded(value: unknown): LoadedModule {
  return { manifest, value };
}

describe('Ember DOM adapter', () => {
  it('exposes atomic mount capabilities and instantiates the module lifecycle', async () => {
    const run = vi.fn((callback: () => void) => callback());
    const adapter = createEmberModuleAdapter({ run });
    const instance: EmberModuleInstance = {
      initialize: vi.fn(),
      dispose: vi.fn(),
      getApplication: vi.fn(() => ({
        autoboot: false,
        isDestroyed: false,
        destroy: vi.fn(),
        visit: vi.fn(),
      })),
    };
    const factory = vi.fn(() => instance);
    const namespace = { createFMRModule: factory };

    expect(adapter.id).toBe('ember-dom');
    expect(adapter.contractVersion).toBe(1);
    expect(adapter.capabilities).toEqual({ mount: true, atomicReplacement: true });
    await expect(adapter.instantiate(loaded(namespace), context)).resolves.toBe(instance);
    expect(factory).toHaveBeenCalledWith(context);
  });

  it('supports distinct adapter identities for independently owned Ember integrations', () => {
    const run = (callback: () => void) => callback();

    expect(createEmberModuleAdapter({ id: 'ember-app-a', run }).id).toBe('ember-app-a');
    expect(createEmberModuleAdapter({ id: 'ember-app-b', run }).id).toBe('ember-app-b');
    expect(() => createEmberModuleAdapter({ id: '  ', run })).toThrow(
      'id must be a non-empty string',
    );
  });

  it('requires an Ember run-loop bridge', () => {
    expect(() => createEmberModuleAdapter({ run: undefined as never })).toThrow(
      'requires the Ember run-loop function',
    );
  });

  it('rejects namespaces without the module factory', async () => {
    const adapter = createEmberModuleAdapter({ run: (callback) => callback() });

    await expect(adapter.instantiate(loaded({}), context)).rejects.toThrow(
      'must export createFMRModule',
    );
    await expect(adapter.instantiate(loaded(null), context)).rejects.toThrow(
      'namespace must be an object',
    );
  });

  it('rejects factories that do not return the complete lifecycle contract', async () => {
    const adapter = createEmberModuleAdapter({ run: (callback) => callback() });

    await expect(
      adapter.instantiate(
        loaded({ createFMRModule: () => ({ initialize() {}, dispose() {} }) }),
        context,
      ),
    ).rejects.toThrow('with getApplication(context)');
    await expect(
      adapter.instantiate(loaded({ createFMRModule: () => null }), context),
    ).rejects.toThrow('with getApplication(context)');
  });
});
