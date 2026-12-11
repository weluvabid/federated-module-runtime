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

  it('aborts and drains a fan-out of independent activations during shutdown', async () => {
    const count = 12;
    const allInitializationsStarted = deferred<void>();
    const allSignalsAborted = deferred<void>();
    const releaseInitializations = deferred<void>();
    const disposed: string[] = [];
    let started = 0;
    let aborted = 0;
    const { runtime } = setup({
      instantiate: (loaded) => ({
        initialize: async (context: RuntimeContext) => {
          context.signal.addEventListener(
            'abort',
            () => {
              aborted += 1;

              if (aborted === count) {
                allSignalsAborted.resolve();
              }
            },
            { once: true },
          );
          started += 1;

          if (started === count) {
            allInitializationsStarted.resolve();
          }

          await releaseInitializations.promise;
        },
        dispose: () => {
          disposed.push(loaded.manifest.id);
        },
      }),
    });
    const moduleIds = Array.from({ length: count }, (_, index) => `shutdown.fanout.${index}`);
    const activations = moduleIds.map((moduleId) =>
      runtime.activate(plan(resolvedModule(manifest(moduleId)))),
    );

    await allInitializationsStarted.promise;
    expect(started).toBe(count);
    const shutdown = runtime.shutdown();

    await allSignalsAborted.promise;
    expect(aborted).toBe(count);
    expect(disposed).toHaveLength(0);

    releaseInitializations.resolve();
    const activationResults = await Promise.allSettled(activations);

    expect(activationResults).toHaveLength(count);
    expect(
      activationResults.every(
        (result) =>
          result.status === 'rejected' &&
          typeof result.reason === 'object' &&
          result.reason !== null &&
          'code' in result.reason &&
          result.reason.code === 'OPERATION_CANCELLED',
      ),
    ).toBe(true);
    // Failed activations perform their own cleanup before shutdown reaches disposal.
    await expect(shutdown).resolves.toEqual([]);

    expect(disposed.sort()).toEqual([...moduleIds].sort());
    expect(runtime.snapshot().instances).toHaveLength(0);

    for (const moduleId of moduleIds) {
      expect(runtime.inspect(moduleId)).toHaveLength(0);
    }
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

  it('blocks replacement until a failed retired generation is collected', async () => {
    const releaseAttempts = new Map<MountedHandle, number>();
    const released: string[] = [];
    const disposed: string[] = [];
    let generation = 0;
    const adapter: ModuleAdapter = {
      id: 'multi-retirement',
      contractVersion: 1,
      capabilities: { mount: true, atomicReplacement: true },
      instantiate: (loaded) => ({
        initialize: () => undefined,
        dispose: () => {
          disposed.push(loaded.manifest.artifact.id);
        },
      }),
      prepareMount: async () => ({ value: 'prepared' }),
      commitMount: async (_prepared: PreparedMount, previous: MountedHandle | undefined) => {
        const active = { value: `handle-${++generation}` };

        return previous === undefined ? { active } : { active, retired: previous };
      },
      abortMount: async () => undefined,
      releaseMount: async (mounted) => {
        const attempts = (releaseAttempts.get(mounted) ?? 0) + 1;

        releaseAttempts.set(mounted, attempts);
        released.push(String(mounted.value));

        if (attempts === 1) {
          throw new Error(`temporary release failure: ${String(mounted.value)}`);
        }
      },
    };
    const { runtime } = setup({ adapter });
    const first = manifest('retirement.chain', 'artifact-v1');
    const second = { ...first, artifact: { ...first.artifact, id: 'artifact-v2' } };
    const third = { ...first, artifact: { ...first.artifact, id: 'artifact-v3' } };
    const target = { id: 'root', value: {} };
    const activationOptions = {
      mountTargets: new Map([['retirement.chain', target]]),
    };

    await runtime.activate(
      plan(resolvedModule({ ...first, adapter: { id: 'multi-retirement' } })),
      activationOptions,
    );
    await runtime.replace(plan(resolvedModule({ ...second, adapter: { id: 'multi-retirement' } })));

    expect(runtime.inspect('retirement.chain')).toMatchObject([
      { artifactId: 'artifact-v2', generation: 2, ownership: 'current', state: 'mounted' },
      {
        artifactId: 'artifact-v1',
        generation: 1,
        ownership: 'retired',
        state: 'failed',
        cleanup: { mount: 'published', retryable: true },
      },
    ]);
    expect(disposed).toEqual([]);

    await expect(
      runtime.replace(plan(resolvedModule({ ...third, adapter: { id: 'multi-retirement' } }))),
    ).rejects.toThrow('has an uncollected retired generation; retry its cleanup first');

    const firstRetry = await runtime.retryRetired('retirement.chain');

    expect(firstRetry).toHaveLength(1);
    expect(firstRetry[0]).toMatchObject({
      mountReleased: true,
      moduleDisposed: true,
      failures: [],
    });
    expect(disposed).toEqual(['artifact-v1']);

    await runtime.replace(plan(resolvedModule({ ...third, adapter: { id: 'multi-retirement' } })));
    expect(runtime.inspect('retirement.chain')).toMatchObject([
      { artifactId: 'artifact-v3', generation: 3, ownership: 'current', state: 'mounted' },
      {
        artifactId: 'artifact-v2',
        generation: 2,
        ownership: 'retired',
        state: 'failed',
        cleanup: { mount: 'published', retryable: true },
      },
    ]);

    const secondRetry = await runtime.retryRetired('retirement.chain');

    expect(secondRetry).toHaveLength(1);
    expect(secondRetry[0]).toMatchObject({
      mountReleased: true,
      moduleDisposed: true,
      failures: [],
    });
    expect(released).toEqual(['handle-1', 'handle-1', 'handle-2', 'handle-2']);
    expect(disposed).toEqual(['artifact-v1', 'artifact-v2']);
    expect(runtime.inspect('retirement.chain')).toMatchObject([
      { artifactId: 'artifact-v3', generation: 3, ownership: 'current', state: 'mounted' },
    ]);
  });

  it('keeps provider ownership pinned by a retired dependent until its cleanup completes', async () => {
    const oldHandle = { value: 'dependent-old' };
    const newHandle = { value: 'dependent-new' };
    const disposed: string[] = [];
    const releaseMount = vi
      .fn()
      .mockImplementationOnce(async () => {
        throw new Error('retired dependent mount release failed');
      })
      .mockImplementation(async () => undefined);
    const adapter: ModuleAdapter = {
      id: 'retired-dependent',
      contractVersion: 1,
      capabilities: { mount: true, atomicReplacement: true },
      instantiate: (loaded) => ({
        initialize: () => undefined,
        dispose: () => {
          disposed.push(loaded.manifest.artifact.id);
        },
      }),
      prepareMount: async () => ({ value: 'prepared' }),
      commitMount: async (_prepared: PreparedMount, previous: MountedHandle | undefined) =>
        previous === undefined ? { active: oldHandle } : { active: newHandle, retired: previous },
      abortMount: async () => undefined,
      releaseMount,
    };
    const { runtime } = setup({
      instantiate: (loaded) => ({
        initialize: () => undefined,
        dispose: () => {
          disposed.push(loaded.manifest.artifact.id);
        },
      }),
      adapter,
    });
    const provider = manifest('retirement.provider');
    const dependent = {
      ...manifest('retirement.dependent', 'dependent-v1'),
      adapter: { id: 'retired-dependent' },
    };
    const replacement = {
      ...dependent,
      artifact: { ...dependent.artifact, id: 'dependent-v2' },
    };
    const dependency = [{ kind: 'module', moduleId: provider.id }] as const;
    const target = { id: 'root', value: {} };

    await runtime.activate(plan(resolvedModule(provider), resolvedModule(dependent, dependency)), {
      mountTargets: new Map([[dependent.id, target]]),
    });
    await runtime.replace(plan(resolvedModule(replacement, dependency)));

    expect(runtime.inspect(dependent.id)).toMatchObject([
      { artifactId: 'dependent-v2', ownership: 'current', state: 'mounted' },
      { artifactId: 'dependent-v1', ownership: 'retired', state: 'failed' },
    ]);

    await expect(runtime.dispose(dependent.id)).resolves.toMatchObject({
      moduleDisposed: true,
      failures: [],
    });
    await expect(runtime.dispose(provider.id)).rejects.toMatchObject({
      code: 'INVALID_TRANSITION',
    });
    expect(disposed).not.toContain('retirement.provider');

    await expect(runtime.retryRetired(dependent.id)).resolves.toMatchObject([
      { mountReleased: true, moduleDisposed: true, failures: [] },
    ]);
    await expect(runtime.dispose(provider.id)).resolves.toMatchObject({
      moduleDisposed: true,
      failures: [],
    });

    expect(releaseMount.mock.calls.map(([handle]) => handle)).toEqual([
      oldHandle,
      newHandle,
      oldHandle,
    ]);
    expect(disposed.sort()).toEqual([
      'dependent-v1',
      'dependent-v2',
      'retirement.provider-artifact',
    ]);
    expect(runtime.inspect(dependent.id)).toHaveLength(0);
    expect(runtime.inspect(provider.id)).toHaveLength(0);
  });

  it('serializes concurrent retired-generation retries without duplicate cleanup', async () => {
    const retryReleaseStarted = deferred<void>();
    const finishRetryRelease = deferred<void>();
    const oldHandle = { value: 'dependent-v1' };
    const newHandle = { value: 'dependent-v2' };
    const releaseMount = vi
      .fn()
      .mockRejectedValueOnce(new Error('initial retired mount release failure'))
      .mockImplementationOnce(async () => {
        retryReleaseStarted.resolve();
        await finishRetryRelease.promise;
      });
    const disposed: string[] = [];
    const adapter: ModuleAdapter = {
      id: 'retry-concurrency',
      contractVersion: 1,
      capabilities: { mount: true, atomicReplacement: true },
      instantiate: (loaded) => ({
        initialize: () => undefined,
        dispose: () => {
          disposed.push(loaded.manifest.id);
        },
      }),
      prepareMount: async () => ({ value: 'prepared' }),
      commitMount: async (_prepared: PreparedMount, previous: MountedHandle | undefined) =>
        previous === undefined ? { active: oldHandle } : { active: newHandle, retired: previous },
      abortMount: async () => undefined,
      releaseMount,
    };
    const { runtime } = setup({ adapter });
    const first = manifest('retry.dependent', 'dependent-v1');
    const second = { ...first, artifact: { ...first.artifact, id: 'dependent-v2' } };
    const target = { id: 'root', value: {} };

    await runtime.activate(
      plan(resolvedModule({ ...first, adapter: { id: 'retry-concurrency' } })),
      { mountTargets: new Map([['retry.dependent', target]]) },
    );
    await runtime.replace(
      plan(resolvedModule({ ...second, adapter: { id: 'retry-concurrency' } })),
    );

    expect(releaseMount).toHaveBeenCalledOnce();
    expect(runtime.inspect('retry.dependent')).toMatchObject([
      { artifactId: 'dependent-v2', ownership: 'current', state: 'mounted' },
      { artifactId: 'dependent-v1', ownership: 'retired', state: 'failed' },
    ]);

    const firstRetry = runtime.retryRetired('retry.dependent');

    await retryReleaseStarted.promise;
    const secondRetry = runtime.retryRetired('retry.dependent');

    expect(releaseMount).toHaveBeenCalledTimes(2);
    expect(disposed).not.toContain('retry.dependent');

    finishRetryRelease.resolve();
    await expect(firstRetry).resolves.toMatchObject([
      { mountReleased: true, moduleDisposed: true, failures: [] },
    ]);
    await expect(secondRetry).resolves.toHaveLength(0);

    expect(releaseMount).toHaveBeenCalledTimes(2);
    expect(disposed).toEqual(['retry.dependent']);
  });

  it('retains a retired generation after one-shot module disposal fails', async () => {
    const resourceCleanup = vi.fn();
    const dispose = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('transient module disposal failure');
      })
      .mockImplementation(() => undefined);
    const { runtime } = setup({
      instantiate: (loaded) => ({
        initialize: (context: RuntimeContext) => {
          if (loaded.manifest.artifact.id === 'resource-v1') {
            context.resources.add(resourceCleanup);
          }
        },
        dispose,
      }),
    });
    const first = manifest('resource.retry', 'resource-v1');
    const second = { ...first, artifact: { ...first.artifact, id: 'resource-v2' } };

    await runtime.activate(plan(resolvedModule(first)));
    await runtime.replace(plan(resolvedModule(second)));

    expect(runtime.inspect('resource.retry')).toMatchObject([
      { artifactId: 'resource-v2', ownership: 'current', state: 'ready' },
      {
        artifactId: 'resource-v1',
        ownership: 'retired',
        state: 'failed',
        cleanup: { mount: 'none', module: 'failed', resources: 'disposed', retryable: false },
      },
    ]);
    expect(resourceCleanup).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();

    const reports = await runtime.retryRetired('resource.retry');

    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ moduleDisposed: false });
    expect(reports[0]?.failures).toHaveLength(1);
    expect(resourceCleanup).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    expect(runtime.inspect('resource.retry')).toMatchObject([
      { artifactId: 'resource-v2', ownership: 'current', state: 'ready' },
      { artifactId: 'resource-v1', ownership: 'retired', state: 'failed' },
    ]);
  });

  it('makes shutdown wait for an admitted retired-generation retry before disposing the current generation', async () => {
    const retryReleaseStarted = deferred<void>();
    const finishRetryRelease = deferred<void>();
    const oldHandle = { value: 'shutdown-old' };
    const newHandle = { value: 'shutdown-new' };
    const disposed: string[] = [];
    const releaseMount = vi
      .fn()
      .mockRejectedValueOnce(new Error('initial retired mount release failure'))
      .mockImplementationOnce(async () => {
        retryReleaseStarted.resolve();
        await finishRetryRelease.promise;
      });
    const adapter: ModuleAdapter = {
      id: 'shutdown-retirement',
      contractVersion: 1,
      capabilities: { mount: true, atomicReplacement: true },
      instantiate: (loaded) => ({
        initialize: () => undefined,
        dispose: () => {
          disposed.push(loaded.manifest.artifact.id);
        },
      }),
      prepareMount: async () => ({ value: 'prepared' }),
      commitMount: async (_prepared: PreparedMount, previous: MountedHandle | undefined) =>
        previous === undefined ? { active: oldHandle } : { active: newHandle, retired: previous },
      abortMount: async () => undefined,
      releaseMount,
    };
    const { runtime } = setup({ adapter });
    const first = manifest('shutdown.retirement', 'shutdown-v1');
    const second = { ...first, artifact: { ...first.artifact, id: 'shutdown-v2' } };
    const target = { id: 'root', value: {} };

    await runtime.activate(
      plan(resolvedModule({ ...first, adapter: { id: 'shutdown-retirement' } })),
      { mountTargets: new Map([['shutdown.retirement', target]]) },
    );
    await runtime.replace(
      plan(resolvedModule({ ...second, adapter: { id: 'shutdown-retirement' } })),
    );

    expect(runtime.inspect('shutdown.retirement')).toMatchObject([
      { artifactId: 'shutdown-v2', ownership: 'current', state: 'mounted' },
      { artifactId: 'shutdown-v1', ownership: 'retired', state: 'failed' },
    ]);

    const retry = runtime.retryRetired('shutdown.retirement');

    await retryReleaseStarted.promise;

    const shutdown = runtime.shutdown();

    expect(disposed).toEqual([]);
    finishRetryRelease.resolve();

    await expect(retry).resolves.toMatchObject([
      { mountReleased: true, moduleDisposed: true, failures: [] },
    ]);
    await expect(shutdown).resolves.toHaveLength(1);

    expect(releaseMount).toHaveBeenCalledTimes(3);
    expect(releaseMount.mock.calls.map(([handle]) => handle)).toEqual([
      oldHandle,
      oldHandle,
      newHandle,
    ]);
    expect(disposed).toEqual(['shutdown-v1', 'shutdown-v2']);
    expect(runtime.inspect('shutdown.retirement')).toHaveLength(0);
    expect(runtime.snapshot().instances).toHaveLength(0);
  });
});
