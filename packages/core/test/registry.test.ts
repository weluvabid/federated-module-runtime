import { describe, expect, it } from 'vitest';
import type { ModuleManifest } from '@federated-module-runtime/contracts';
import { ModuleRegistry } from '../src/registry.js';
import { FMRRuntimeError } from '../src/errors.js';

const manifest = (version: number, artifactId = `catalog-${version}`): ModuleManifest => ({
  manifestVersion: 1,
  contractVersion: 1,
  id: 'commerce.catalog',
  version: { major: version, minor: 0, patch: 0 },
  artifact: {
    id: artifactId,
    integrity: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  },
  loader: { id: 'native-esm' },
  adapter: { id: 'headless' },
  dependencies: [],
});

const version = (major: number) => ({ major, minor: 0, patch: 0 });

describe('ModuleRegistry', () => {
  it('keeps registry identity immutable at runtime', () => {
    const registry = new ModuleRegistry({ id: 'checkout-app' });

    expect(registry.id).toBe('checkout-app');
    expect(Object.getOwnPropertyDescriptor(registry, 'id')).toEqual({
      value: 'checkout-app',
      enumerable: true,
      writable: false,
      configurable: false,
    });
    expect(Reflect.set(registry, 'id', 'other-registry')).toBe(false);
    expect(() => Object.defineProperty(registry, 'id', { value: 'other-registry' })).toThrow(
      TypeError,
    );
    expect(registry.snapshot().id).toBe('checkout-app@0');
  });

  it('rejects invalid registry identities', () => {
    for (const id of ['', 'has spaces', 'x'.repeat(129), '-starts-with-hyphen']) {
      expect(() => new ModuleRegistry({ id })).toThrow(FMRRuntimeError);
    }
  });

  it('snapshots registry identity without invoking option getters', () => {
    let invoked = false;
    const options = Object.defineProperty({}, 'id', {
      enumerable: true,
      get() {
        invoked = true;

        return 'checkout-app';
      },
    });

    expect(() => new ModuleRegistry(options as { id: string })).toThrow(FMRRuntimeError);
    expect(invoked).toBe(false);
  });

  it('uses the validated registry identity snapshot exactly once', () => {
    let reads = 0;
    const options = new Proxy(
      { id: 'checkout-app' },
      {
        get() {
          reads += 1;

          return reads === 1 ? 'checkout-app' : 'other-app';
        },
      },
    );
    const registry = new ModuleRegistry(options);

    expect(registry.id).toBe('checkout-app');
    expect(registry.snapshot().id).toBe('checkout-app@0');
    expect(reads).toBe(0);
  });

  it('normalizes hostile registry option inspection failures', () => {
    const options = new Proxy(
      { id: 'checkout-app' },
      {
        getOwnPropertyDescriptor() {
          throw new Error('descriptor trap failed');
        },
      },
    );

    try {
      new ModuleRegistry(options);
      throw new Error('expected construction to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(FMRRuntimeError);
      expect((error as FMRRuntimeError).code).toBe('REGISTRY_CONFLICT');
      expect((error as FMRRuntimeError).cause).toBeInstanceOf(Error);
    }
  });

  it('registers versions, returns deterministic immutable snapshots and caches unchanged snapshots', () => {
    const registry = new ModuleRegistry({ id: 'checkout-app' });

    registry.registerMany([manifest(2), manifest(1)]);
    const first = registry.snapshot();

    expect(first.id).toBe('checkout-app@1');
    expect(first.manifests.map((entry) => entry.version.major)).toEqual([1, 2]);
    expect(registry.snapshot()).toBe(first);
    expect(Object.isFrozen(first.manifests)).toBe(true);
    expect(registry.getVersions('commerce.catalog').map((entry) => entry.version.major)).toEqual([
      2, 1,
    ]);
  });

  it('treats exact registration as idempotent and rejects conflicting artifacts', () => {
    const registry = new ModuleRegistry({ id: 'checkout-app' });

    expect(registry.register(manifest(1))).toEqual({ changed: true, revision: 1 });
    expect(registry.register(manifest(1))).toEqual({ changed: false, revision: 1 });
    expect(() => registry.register(manifest(1, 'different-build'))).toThrow(FMRRuntimeError);
    expect(registry.revision).toBe(1);
  });

  it('rejects conflicting artifacts for the same module version without committing any mutation', () => {
    const registry = new ModuleRegistry({ id: 'checkout-app' });

    expect(() =>
      registry.registerMany([manifest(1), manifest(1, 'conflicting-batch-artifact')]),
    ).toThrow(FMRRuntimeError);
    expect(registry.size).toBe(0);
    expect(registry.revision).toBe(0);
  });

  it('snapshots batch arrays without invoking property get traps', () => {
    const registry = new ModuleRegistry({ id: 'checkout-app' });
    let invoked = false;
    const batch = new Proxy([manifest(1)], {
      get() {
        invoked = true;
        throw new Error('get trap must not run');
      },
    });

    expect(registry.registerMany(batch)).toEqual({ changed: true, revision: 1 });
    expect(invoked).toBe(false);
  });

  it('rejects sparse, accessor-backed and custom-property batch arrays', () => {
    const registry = new ModuleRegistry({ id: 'checkout-app' });
    const sparse = new Array(1);
    const accessor: unknown[] = [];

    Object.defineProperty(accessor, '0', {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('accessor must not run');
      },
    });
    accessor.length = 1;
    const custom = [manifest(1)] as unknown[] & { extra?: boolean };

    custom.extra = true;

    for (const batch of [sparse, accessor, custom]) {
      expect(() => registry.registerMany(batch)).toThrow(FMRRuntimeError);
    }

    expect(registry.size).toBe(0);
    expect(registry.revision).toBe(0);
  });

  it('normalizes hostile batch proxy inspection failures', () => {
    const registry = new ModuleRegistry({ id: 'checkout-app' });
    const batch = new Proxy([manifest(1)], {
      ownKeys() {
        throw new Error('ownKeys trap failed');
      },
    });

    try {
      registry.registerMany(batch);
      throw new Error('expected registration to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(FMRRuntimeError);
      expect((error as FMRRuntimeError).code).toBe('INVALID_MANIFEST');
      expect((error as FMRRuntimeError).cause).toBeInstanceOf(Error);
    }

    expect(registry.size).toBe(0);
    expect(registry.revision).toBe(0);
  });

  it('preserves prior snapshots and supports guarded unregister', () => {
    const registry = new ModuleRegistry({ id: 'checkout-app' });

    registry.register(manifest(1));
    const oldSnapshot = registry.snapshot();

    expect(() => registry.unregister('commerce.catalog', version(1), 'wrong-artifact')).toThrow(
      FMRRuntimeError,
    );
    expect(registry.unregister('commerce.catalog', version(1), 'catalog-1').changed).toBe(true);
    expect(registry.snapshot().manifests).toHaveLength(0);
    expect(oldSnapshot.manifests).toHaveLength(1);
  });
});
