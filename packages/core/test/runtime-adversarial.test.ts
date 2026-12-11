import { describe, expect, it, vi } from 'vitest';
import type {
  LoadRequest,
  ModuleAdapter,
  ModuleLoader,
  ModuleManifest,
  MountedHandle,
  PreparedMount,
  ResolvedModule,
  ResolvedPlan,
  RuntimeContext,
} from '@federated-module-runtime/contracts';
import { FMRRuntime } from '../src/runtime.js';
import { ModuleAdapterRegistry, ModuleLoaderRegistry } from '../src/integrations.js';

const version = { major: 1, minor: 0, patch: 0 } as const;
const integrity = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

function manifest(id: string, artifactId = `${id}-artifact`): ModuleManifest {
  return {
    manifestVersion: 1,
    contractVersion: 1,
    id,
    version,
    artifact: { id: artifactId, integrity },
    loader: { id: 'native-esm' },
    adapter: { id: 'headless' },
    dependencies: [],
  };
}

function resolvedModule(
  manifestValue: ModuleManifest,
  dependencies: ResolvedModule['dependencies'] = [],
): ResolvedModule {
  return { manifest: manifestValue, dependencies };
}

function plan(...modules: ResolvedModule[]): ResolvedPlan {
  return {
    registrySnapshotId: 'registry@adversarial',
    policyRevision: 'policy-adversarial',
    rootModuleIds: modules.map(({ manifest: entry }) => entry.id),
    modules,
    decisions: [],
  };
}

function deferred<T = void>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

function setup(
  options: {
    readonly load?: ModuleLoader['load'];
    readonly instantiate?: ModuleAdapter['instantiate'];
    readonly adapter?: ModuleAdapter;
  } = {},
) {
  const loaders = new ModuleLoaderRegistry();
  const adapters = new ModuleAdapterRegistry();
  const loader: ModuleLoader = {
    id: 'native-esm',
    contractVersion: 1,
    load:
      options.load ?? (async (request: LoadRequest) => ({ manifest: request.manifest, value: {} })),
  };
  const headlessAdapter: ModuleAdapter = {
    id: 'headless',
    contractVersion: 1,
    capabilities: { mount: false, atomicReplacement: false },
    instantiate:
      options.instantiate ?? (() => ({ initialize: () => undefined, dispose: () => undefined })),
  };
  const adapter = options.adapter ?? headlessAdapter;

  loaders.register(loader);

  if (adapter.id !== 'headless') {
    adapters.register(headlessAdapter);
  }

  adapters.register(adapter);
  let sequence = 0;
  const runtime = new FMRRuntime({
    runtimeId: 'runtime-adversarial',
    loaders,
    adapters,
    idFactory: () => `adversarial-${++sequence}`,
    now: () => sequence,
    monotonicNow: () => sequence,
  });

  return { runtime, loader, adapter };
}

describe('FMRRuntime adversarial validation', () => {
  it('coalesces a burst of same-module activation requests without duplicate ownership', async () => {
    const load = vi.fn(async (request: LoadRequest) => ({
      manifest: request.manifest,
      value: {},
    }));
    const instantiate = vi.fn(() => ({ initialize: () => undefined, dispose: () => undefined }));
    const { runtime } = setup({ load, instantiate });
    const resolved = plan(resolvedModule(manifest('burst.module')));

    const snapshots = await Promise.all(
      Array.from({ length: 64 }, () => runtime.activate(resolved)),
    );

    expect(load).toHaveBeenCalledOnce();
    expect(instantiate).toHaveBeenCalledOnce();
    expect(runtime.inspect('burst.module')).toMatchObject([
      { moduleId: 'burst.module', generation: 1, state: 'ready', ownership: 'current' },
    ]);
    expect(snapshots.every((snapshot) => snapshot.length === 1)).toBe(true);
  });

  it('coalesces concurrent disposal requests into one cleanup of the active generation', async () => {
    const dispose = vi.fn();
    const { runtime } = setup({
      instantiate: () => ({ initialize: () => undefined, dispose }),
    });

    await runtime.activate(plan(resolvedModule(manifest('dispose.burst'))));

    const reports = await Promise.all(
      Array.from({ length: 32 }, () => runtime.dispose('dispose.burst')),
    );

    expect(dispose).toHaveBeenCalledOnce();
    expect(reports).toHaveLength(32);
    expect(reports.every((report) => report.moduleDisposed && report.failures.length === 0)).toBe(
      true,
    );
    expect(runtime.inspect('dispose.burst')).toHaveLength(0);
  });

  it('allows independent module loads to overlap under concurrent admission', async () => {
    const count = 16;
    const allEntered = deferred<void>();
    const release = deferred<void>();
    let entered = 0;
    const load = vi.fn(async (request: LoadRequest) => {
      entered += 1;

      if (entered === count) {
        allEntered.resolve();
      }

      await release.promise;

      return { manifest: request.manifest, value: {} };
    });
    const { runtime } = setup({ load });

    const activations = Array.from({ length: count }, (_, index) =>
      runtime.activate(plan(resolvedModule(manifest(`parallel.${index}`)))),
    );

    await allEntered.promise;
    expect(load).toHaveBeenCalledTimes(count);
    release.resolve();
    await Promise.all(activations);

    expect(runtime.snapshot().instances).toHaveLength(count);
  });

  it('cancels initialization on disposal and waits for cleanup before reporting completion', async () => {
    const initializeStarted = deferred<void>();
    const releaseInitialize = deferred<void>();
    const aborted = deferred<void>();
    const dispose = vi.fn();
    let activationSignal: AbortSignal | undefined;
    const { runtime } = setup({
      instantiate: () => ({
        initialize: async (context: RuntimeContext) => {
          activationSignal = context.signal;
          context.signal.addEventListener('abort', () => aborted.resolve(), { once: true });
          initializeStarted.resolve();
          await releaseInitialize.promise;
        },
        dispose,
      }),
    });

    const activation = runtime.activate(plan(resolvedModule(manifest('cancel.module'))));

    await initializeStarted.promise;
    const disposal = runtime.dispose('cancel.module');

    await aborted.promise;
    expect(activationSignal?.aborted).toBe(true);

    releaseInitialize.resolve();
    await expect(activation).rejects.toMatchObject({ code: 'OPERATION_CANCELLED' });
    await expect(disposal).resolves.toMatchObject({
      mountReleased: true,
      moduleDisposed: true,
      failures: [],
    });

    expect(dispose).toHaveBeenCalledOnce();
    expect(runtime.inspect('cancel.module')).toHaveLength(0);
  });

  it('aborts staged replacement on shutdown without publishing it or leaking its instance', async () => {
    const replacementStarted = deferred<void>();
    const releaseReplacement = deferred<void>();
    const replacementAborted = deferred<void>();
    const disposed: string[] = [];
    const { runtime } = setup({
      instantiate: (loaded) => ({
        initialize: async (context: RuntimeContext) => {
          if (loaded.manifest.artifact.id === 'next-artifact') {
            context.signal.addEventListener('abort', () => replacementAborted.resolve(), {
              once: true,
            });
            replacementStarted.resolve();
            await releaseReplacement.promise;
          }
        },
        dispose: () => {
          disposed.push(loaded.manifest.artifact.id);
        },
      }),
    });
    const previous = manifest('replace.module');
    const next = manifest('replace.module', 'next-artifact');

    await runtime.activate(plan(resolvedModule(previous)));
    const replacement = runtime.replace(plan(resolvedModule(next)));

    await replacementStarted.promise;
    const shutdown = runtime.shutdown();

    await replacementAborted.promise;
    releaseReplacement.resolve();

    await expect(replacement).rejects.toMatchObject({ code: 'OPERATION_CANCELLED' });
    await expect(shutdown).resolves.toHaveLength(1);

    expect(disposed.sort()).toEqual(['next-artifact', 'replace.module-artifact']);
    expect(runtime.inspect('replace.module')).toHaveLength(0);
    expect(runtime.snapshot().instances).toHaveLength(0);
  });

  it('keeps a provider pinned until every active dependent has released ownership', async () => {
    const disposed: string[] = [];
    const { runtime } = setup({
      instantiate: (loaded) => ({
        initialize: () => undefined,
        dispose: () => {
          disposed.push(loaded.manifest.id);
        },
      }),
    });
    const provider = manifest('provider.core');
    const first = manifest('dependent.first');
    const second = manifest('dependent.second');

    await runtime.activate(
      plan(
        resolvedModule(provider),
        resolvedModule(first, [{ kind: 'module', moduleId: 'provider.core' }]),
        resolvedModule(second, [{ kind: 'module', moduleId: 'provider.core' }]),
      ),
    );

    await runtime.dispose('dependent.first');
    await expect(runtime.dispose('provider.core')).rejects.toMatchObject({
      code: 'INVALID_TRANSITION',
    });

    await runtime.dispose('dependent.second');
    await expect(runtime.dispose('provider.core')).resolves.toMatchObject({
      moduleDisposed: true,
      failures: [],
    });

    expect(disposed.sort()).toEqual(['dependent.first', 'dependent.second', 'provider.core']);
  });

  it('releases replacement staging pins when instantiation fails before a record exists', async () => {
    const { runtime } = setup({
      instantiate: (loaded) => {
        if (loaded.manifest.artifact.id === 'dependent-v2') {
          throw new Error('staged instantiation failed');
        }

        return { initialize: () => undefined, dispose: () => undefined };
      },
    });
    const provider = manifest('pin.provider');
    const dependent = manifest('pin.dependent');
    const replacement = manifest('pin.dependent', 'dependent-v2');
    const dependency = [{ kind: 'module', moduleId: 'pin.provider' }] as const;

    await runtime.activate(plan(resolvedModule(provider), resolvedModule(dependent, dependency)));
    await expect(
      runtime.replace(plan(resolvedModule(replacement, dependency))),
    ).rejects.toMatchObject({ code: 'INSTANTIATION_FAILED' });

    expect(runtime.inspect('pin.dependent')).toMatchObject([
      { artifactId: 'pin.dependent-artifact', generation: 1, state: 'ready' },
    ]);

    await runtime.dispose('pin.dependent');
    await expect(runtime.dispose('pin.provider')).resolves.toMatchObject({
      moduleDisposed: true,
      failures: [],
    });
  });

  it('does not double-dispose when shutdown races an admitted disposal', async () => {
    const disposeStarted = deferred<void>();
    const releaseDispose = deferred<void>();
    const dispose = vi.fn(async () => {
      disposeStarted.resolve();
      await releaseDispose.promise;
    });
    const { runtime } = setup({
      instantiate: () => ({ initialize: () => undefined, dispose }),
    });

    await runtime.activate(plan(resolvedModule(manifest('dispose.shutdown-race'))));
    const disposal = runtime.dispose('dispose.shutdown-race');

    await disposeStarted.promise;
    const shutdown = runtime.shutdown();

    releaseDispose.resolve();
    await expect(disposal).resolves.toMatchObject({ moduleDisposed: true, failures: [] });
    await expect(shutdown).resolves.toHaveLength(0);

    expect(dispose).toHaveBeenCalledOnce();
    expect(runtime.snapshot().instances).toHaveLength(0);
  });

  it('aborts a prepared mount on disposal without committing or losing the prepared token', async () => {
    const prepareStarted = deferred<void>();
    const releasePrepare = deferred<void>();
    const aborted = deferred<void>();
    const abortMount = vi.fn();
    const commitMount = vi.fn(async () => ({ active: { value: 'unexpected' } }));
    const dispose = vi.fn();
    const adapter: ModuleAdapter = {
      id: 'mountable',
      contractVersion: 1,
      capabilities: { mount: true, atomicReplacement: false },
      instantiate: () => ({ initialize: () => undefined, dispose }),
      prepareMount: async (_instance, _target, context) => {
        context.signal.addEventListener('abort', () => aborted.resolve(), { once: true });
        prepareStarted.resolve();
        await releasePrepare.promise;

        return { value: 'prepared-token' };
      },
      commitMount,
      abortMount,
      releaseMount: async () => undefined,
    };
    const { runtime } = setup({ adapter });
    const activation = runtime.activate(
      plan(resolvedModule({ ...manifest('mount.cancel'), adapter: { id: 'mountable' } })),
      { mountTargets: new Map([['mount.cancel', { id: 'root', value: {} }]]) },
    );

    await prepareStarted.promise;
    const disposal = runtime.dispose('mount.cancel');

    await aborted.promise;
    releasePrepare.resolve();

    await expect(activation).rejects.toMatchObject({ code: 'OPERATION_CANCELLED' });
    await expect(disposal).resolves.toMatchObject({ moduleDisposed: true, failures: [] });

    expect(abortMount).toHaveBeenCalledOnce();
    expect(commitMount).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledOnce();
    expect(runtime.inspect('mount.cancel')).toHaveLength(0);
  });

  it('finishes an atomic mount handoff already in progress, then honors queued disposal', async () => {
    const replacementCommitStarted = deferred<void>();
    const releaseReplacementCommit = deferred<void>();
    const replacementAborted = deferred<void>();
    const oldHandle = { value: 'old-handle' };
    const newHandle = { value: 'new-handle' };
    const disposed: string[] = [];
    const adapter: ModuleAdapter = {
      id: 'atomic-mount',
      contractVersion: 1,
      capabilities: { mount: true, atomicReplacement: true },
      instantiate: (loaded) => ({
        initialize: () => undefined,
        dispose: () => {
          disposed.push(loaded.manifest.artifact.id);
        },
      }),
      prepareMount: async () => ({ value: 'prepared' }),
      commitMount: async (
        _prepared: PreparedMount,
        previous: MountedHandle | undefined,
        context: RuntimeContext,
      ) => {
        if (previous === undefined) {
          return { active: oldHandle };
        }

        context.signal.addEventListener('abort', () => replacementAborted.resolve(), {
          once: true,
        });
        replacementCommitStarted.resolve();
        await releaseReplacementCommit.promise;

        return { active: newHandle, retired: previous };
      },
      abortMount: async () => undefined,
      releaseMount: async () => undefined,
    };
    const { runtime } = setup({ adapter });
    const first = manifest('commit.race');
    const next = { ...first, artifact: { ...first.artifact, id: 'commit.race-v2' } };
    const target = { id: 'root', value: {} };

    await runtime.activate(plan(resolvedModule({ ...first, adapter: { id: 'atomic-mount' } })), {
      mountTargets: new Map([['commit.race', target]]),
    });
    const replacement = runtime.replace(
      plan(resolvedModule({ ...next, adapter: { id: 'atomic-mount' } })),
    );

    await replacementCommitStarted.promise;
    const disposal = runtime.dispose('commit.race');

    await replacementAborted.promise;
    releaseReplacementCommit.resolve();

    await expect(replacement).resolves.toBeDefined();
    await expect(disposal).resolves.toMatchObject({ moduleDisposed: true, failures: [] });

    expect(disposed.sort()).toEqual(['commit.race-artifact', 'commit.race-v2']);
    expect(runtime.inspect('commit.race')).toHaveLength(0);
  });
});
