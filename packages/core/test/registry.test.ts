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
