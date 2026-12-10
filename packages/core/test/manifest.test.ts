import { describe, expect, it } from 'vitest';
import type { ModuleManifest } from '@federated-module-runtime/contracts';
import { normalizeManifest } from '../src/manifest.js';
import { FMRRuntimeError } from '../src/errors.js';

const validManifest = (): ModuleManifest => ({
  manifestVersion: 1,
  contractVersion: 1,
  id: 'commerce.catalog',
  version: { major: 2, minor: 1, patch: 0 },
  artifact: {
    id: 'catalog-build-1',
    integrity: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  },
  loader: { id: 'native-esm', options: { specifier: 'https://cdn.example.test/catalog.js' } },
  adapter: { id: 'react' },
  dependencies: [],
});

describe('manifest normalization', () => {
  it('copies and deeply freezes valid manifest metadata', () => {
    const source = validManifest();
    const normalized = normalizeManifest(source);

    expect(normalized).not.toBe(source);
    expect(Object.isFrozen(normalized)).toBe(true);
    expect(Object.isFrozen(normalized.loader.options)).toBe(true);
    expect(normalized).toEqual(source);
  });

  it('rejects invalid integrity, duplicate dependencies and unknown properties', () => {
    const invalidIntegrity = validManifest();

    (invalidIntegrity.artifact as { id: string; integrity: string }).integrity =
      'sha256-not-a-digest';
    expect(() => normalizeManifest(invalidIntegrity)).toThrow(FMRRuntimeError);

    const duplicateDependencies = validManifest();

    (duplicateDependencies as unknown as { dependencies: unknown[] }).dependencies = [
      { moduleId: 'shared.ui', version: {} },
      { moduleId: 'shared.ui', version: {} },
    ];
    expect(() => normalizeManifest(duplicateDependencies)).toThrow(FMRRuntimeError);

    expect(() => normalizeManifest({ ...validManifest(), surprise: true })).toThrow(
      FMRRuntimeError,
    );
  });

  it('rejects circular, sparse and non-JSON metadata', () => {
    const source = validManifest();
    const cyclic: Record<string, unknown> = {};

    cyclic['self'] = cyclic;
    (source.loader as { id: string; options: Record<string, unknown> }).options = { cyclic };
    expect(() => normalizeManifest(source)).toThrow(FMRRuntimeError);

    const sparse = validManifest();

    (sparse as unknown as { requires: unknown[] }).requires = new Array(1);
    expect(() => normalizeManifest(sparse)).toThrow(FMRRuntimeError);
  });
});
