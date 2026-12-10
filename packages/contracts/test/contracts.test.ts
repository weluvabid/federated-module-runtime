import { describe, expect, it } from 'vitest';
import type {
  ModuleAdapter,
  ModuleManifest,
  ModuleInstance,
  MountedHandle,
  PreparedMount,
  MountTarget,
  RuntimeContext,
} from '../src/index.js';

const manifest = {
  manifestVersion: 1,
  contractVersion: 1,
  id: 'commerce.catalog',
  version: { major: 2, minor: 1, patch: 0 },
  artifact: {
    id: 'catalog-build-2026-12-10.1',
    integrity: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  },
  loader: {
    id: 'native-esm',
    options: { specifier: 'https://cdn.example.test/catalog.js' },
  },
  adapter: {
    id: 'react',
    options: { exportName: 'default' },
  },
  dependencies: [],
  requires: [],
  provides: [],
} satisfies ModuleManifest;

const headlessInstance: ModuleInstance = {
  initialize: () => undefined,
  dispose: () => undefined,
};

const headlessAdapter: ModuleAdapter = {
  id: 'headless',
  contractVersion: 1,
  capabilities: { mount: false, atomicReplacement: false },
  instantiate: (_loaded, _context: RuntimeContext) => headlessInstance,
};

const mountedHandle = { value: {} } satisfies MountedHandle;
const preparedMount = { value: {} } satisfies PreparedMount;

const atomicAdapter: ModuleAdapter = {
  id: 'atomic-dom',
  contractVersion: 1,
  capabilities: { mount: true, atomicReplacement: true },
  instantiate: (_loaded, _context: RuntimeContext) => headlessInstance,
  prepareMount: (_instance: ModuleInstance, _target: MountTarget, _context: RuntimeContext) =>
    preparedMount,
  commitMount: (
    _prepared: PreparedMount,
    previous: MountedHandle | undefined,
    _context: RuntimeContext,
  ) => ({
    active: mountedHandle,
    ...(previous === undefined ? {} : { retired: previous }),
  }),
  abortMount: () => undefined,
  releaseMount: () => undefined,
};

describe('FMR contracts', () => {
  it('keeps manifests JSON-serializable', () => {
    expect(JSON.parse(JSON.stringify(manifest))).toEqual(manifest);
  });

  it('supports headless adapters without framework mount primitives', () => {
    expect(headlessAdapter.capabilities).toEqual({
      mount: false,
      atomicReplacement: false,
    });
    expect('prepareMount' in headlessAdapter).toBe(false);
  });

  it('models atomic mount replacement through adapter-owned handles', () => {
    expect(atomicAdapter.capabilities.atomicReplacement).toBe(true);
  });
});
