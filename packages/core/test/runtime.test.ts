import { describe, expect, it, vi } from 'vitest';
import type {
  CapabilityBinding,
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

function manifest(
  id: string,
  options: {
    readonly loader?: string;
    readonly adapter?: string;
    readonly dependencies?: ModuleManifest['dependencies'];
    readonly requires?: ModuleManifest['requires'];
    readonly provides?: ModuleManifest['provides'];
  } = {},
): ModuleManifest {
  return {
    manifestVersion: 1,
    contractVersion: 1,
    id,
    version,
    artifact: { id: `${id}-artifact`, integrity },
    loader: { id: options.loader ?? 'native-esm' },
    adapter: { id: options.adapter ?? 'headless' },
    dependencies: options.dependencies ?? [],
    ...(options.requires === undefined ? {} : { requires: options.requires }),
    ...(options.provides === undefined ? {} : { provides: options.provides }),
  };
}

function module(
  manifestValue: ModuleManifest,
  dependencies: ResolvedModule['dependencies'] = [],
): ResolvedModule {
  return { manifest: manifestValue, dependencies };
}

function plan(...modules: ResolvedModule[]): ResolvedPlan {
  return {
    registrySnapshotId: 'registry@1',
    policyRevision: 'policy-1',
    rootModuleIds: modules.map((entry) => entry.manifest.id),
    modules,
    decisions: [],
  };
}

function setup(
  options: {
    readonly load?: ModuleLoader['load'];
    readonly instantiate?: ModuleAdapter['instantiate'];
    readonly adapter?: ModuleAdapter;
    readonly hostCapabilities?: readonly CapabilityBinding[];
    readonly maxEvents?: number;
    readonly maxTraces?: number;
  } = {},
) {
  const loaders = new ModuleLoaderRegistry();
  const adapters = new ModuleAdapterRegistry();
  const loader: ModuleLoader = {
    id: 'native-esm',
    contractVersion: 1,
    load:
      options.load ??
      (async (request: LoadRequest) => ({
        manifest: request.manifest,
        value: { namespace: request.manifest.id },
      })),
  };
  const headlessAdapter: ModuleAdapter = {
    id: 'headless',
    contractVersion: 1,
    capabilities: { mount: false, atomicReplacement: false },
    instantiate:
      options.instantiate ??
      (() => ({
        initialize: () => undefined,
        dispose: () => undefined,
      })),
  };
  const adapter = options.adapter ?? headlessAdapter;

  loaders.register(loader);

  if (adapter.id !== 'headless') {
    adapters.register(headlessAdapter);
  }

  adapters.register(adapter);
  let sequence = 0;
  const runtime = new FMRRuntime({
    runtimeId: 'runtime-test',
    loaders,
    adapters,
    ...(options.hostCapabilities === undefined
      ? {}
      : { hostCapabilities: options.hostCapabilities }),
    ...(options.maxEvents === undefined ? {} : { maxEvents: options.maxEvents }),
    ...(options.maxTraces === undefined ? {} : { maxTraces: options.maxTraces }),
    idFactory: () => `id-${++sequence}`,
    now: () => sequence,
  });

  return { runtime, loaders, adapters, loader, adapter };
}

describe('FMRRuntime activation', () => {
  it('publishes resolved planner decisions to bounded diagnostics', async () => {
    const { runtime } = setup();
    const app = manifest('app.shell');
    const resolved = {
      ...plan(module(app)),
      decisions: [
        {
          kind: 'selected',
          moduleId: 'app.shell',
          artifactId: 'app.shell-artifact',
          reason: 'ROOT_REQUEST',
        },
        {
          kind: 'omitted-optional',
          requesterId: 'app.shell',
          moduleId: 'missing.optional',
          reason: 'OPTIONAL_DEPENDENCY_UNAVAILABLE',
        },
      ],
    } satisfies ResolvedPlan;

    await runtime.activate(resolved);

    const decisions = runtime.diagnostics.decisions();

    expect(decisions).toMatchObject([
      {
        subject: 'module:app.shell',
        outcome: 'selected',
        reason: 'ROOT_REQUEST',
      },
      {
        subject: 'module:missing.optional',
        outcome: 'omitted',
        reason: 'OPTIONAL_DEPENDENCY_UNAVAILABLE',
      },
      {
        subject: 'module:app.shell',
        outcome: 'selected',
        reason: 'resolved plan activation completed',
      },
    ]);

    const planTraceId = decisions[0]?.traceId;

    expect(planTraceId).toBeDefined();

    if (planTraceId !== undefined) {
      expect(runtime.getTrace(planTraceId)?.complete).toBe(true);
    }
  });

  it('activates modules in dependency-first order and exposes immutable snapshots', async () => {
    const initialized: string[] = [];
    const { runtime } = setup({
      instantiate: async (loaded) => ({
        initialize: () => {
          initialized.push(loaded.manifest.id);
        },
        dispose: () => undefined,
      }),
    });
    const dependency = manifest('shared.core');
    const app = manifest('app.shell');

    const snapshots = await runtime.activate(
      plan(module(dependency), module(app, [{ kind: 'module', moduleId: 'shared.core' }])),
    );

    expect(initialized).toEqual(['shared.core', 'app.shell']);
    expect(snapshots.map((entry) => entry.moduleId)).toEqual(['shared.core', 'app.shell']);
    expect(snapshots.every((entry) => entry.state === 'ready')).toBe(true);
    expect(Object.isFrozen(snapshots)).toBe(true);
  });

  it('is idempotent for the same artifact and rejects a different active artifact', async () => {
    const load = vi.fn(async (request: LoadRequest) => ({ manifest: request.manifest, value: {} }));
    const { runtime } = setup({ load });
    const first = manifest('app.shell');

    await runtime.activate(plan(module(first)));
    await runtime.activate(plan(module(first)));
    expect(load).toHaveBeenCalledOnce();

    const other = { ...first, artifact: { ...first.artifact, id: 'other-artifact' } };

    await expect(runtime.activate(plan(module(other)))).rejects.toThrowError(
      expect.objectContaining({ code: 'REPLACEMENT_FAILED' }),
    );
  });

  it('serializes concurrent activation requests for the same module', async () => {
    const load = vi.fn(async (request: LoadRequest) => {
      await Promise.resolve();

      return { manifest: request.manifest, value: {} };
    });
    const instantiate = vi.fn(() => ({ initialize: () => undefined, dispose: () => undefined }));
    const { runtime } = setup({ load, instantiate });
    const resolved = plan(module(manifest('app.shell')));

    await Promise.all([runtime.activate(resolved), runtime.activate(resolved)]);

    expect(load).toHaveBeenCalledOnce();
    expect(instantiate).toHaveBeenCalledOnce();
    expect(runtime.inspect('app.shell')).toHaveLength(1);
  });

  it('increments generations across disposal and reactivation', async () => {
    const { runtime } = setup();
    const resolved = plan(module(manifest('app.shell')));

    await runtime.activate(resolved);
    const firstGeneration = runtime.inspect('app.shell')[0]?.generation;

    await runtime.dispose('app.shell');
    await runtime.activate(resolved);
    const secondGeneration = runtime.inspect('app.shell')[0]?.generation;

    expect(firstGeneration).toBe(1);
    expect(secondGeneration).toBe(2);
  });

  it('checks dependency activation before activating a dependent module', async () => {
    const { runtime } = setup();
    const app = manifest('app.shell');

    await expect(
      runtime.activate(plan(module(app, [{ kind: 'module', moduleId: 'shared.core' }]))),
    ).rejects.toThrowError(expect.objectContaining({ code: 'DEPENDENCY_CONFLICT' }));
    expect(runtime.inspect('app.shell')).toHaveLength(0);
  });

  it('pins dependencies while dependents are active and releases pins after disposal', async () => {
    const { runtime } = setup();
    const provider = manifest('shared.core');
    const app = manifest('app.shell');

    await runtime.activate(
      plan(module(provider), module(app, [{ kind: 'module', moduleId: 'shared.core' }])),
    );
    await expect(runtime.dispose('shared.core')).rejects.toThrowError(
      expect.objectContaining({ code: 'INVALID_TRANSITION' }),
    );

    await runtime.dispose('app.shell');
    await expect(runtime.dispose('shared.core')).resolves.toMatchObject({ moduleDisposed: true });
  });

  it('aborts in-flight loading when disposal is requested', async () => {
    let started!: () => void;
    const load = vi.fn(
      (_request: LoadRequest, signal: AbortSignal) =>
        new Promise<{
          manifest: ModuleManifest;
          value: unknown;
        }>((_resolve, reject) => {
          started();
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
    );
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { runtime } = setup({ load });
    const activation = runtime.activate(plan(module(manifest('app.shell'))));

    await startedPromise;
    const disposal = runtime.dispose('app.shell');

    await expect(activation).rejects.toThrowError(
      expect.objectContaining({ code: 'OPERATION_CANCELLED' }),
    );
    await expect(disposal).resolves.toMatchObject({ moduleDisposed: true, mountReleased: true });
    expect(runtime.inspect('app.shell')).toHaveLength(0);
  });

  it('publishes declared capabilities only during initialization', async () => {
    let observed: unknown;
    const providerManifest = manifest('shared.catalog', {
      provides: [{ id: 'catalog.data', version }],
    });
    const consumerManifest = manifest('app.shell', {
      dependencies: [
        {
          moduleId: 'shared.catalog',
          version: {
            lower: { version, inclusive: true },
            upper: { version, inclusive: true },
          },
        },
      ],
      requires: [
        {
          id: 'catalog.data',
          version: {
            lower: { version, inclusive: true },
            upper: { version, inclusive: true },
          },
        },
      ],
    });
    const { runtime } = setup({
      instantiate: async (loaded) => ({
        initialize: (context: RuntimeContext) => {
          if (loaded.manifest.id === 'shared.catalog') {
            context.publishCapability({ id: 'catalog.data', version, value: { products: 42 } });
          } else {
            observed = context.capabilities.get('catalog.data')?.value;
          }
        },
        dispose: () => undefined,
      }),
    });

    const resolved = plan(
      module(providerManifest),
      module(consumerManifest, [
        { kind: 'module', moduleId: 'shared.catalog' },
        {
          kind: 'capability',
          capabilityId: 'catalog.data',
          provider: { kind: 'module', moduleId: 'shared.catalog' },
        },
      ]),
    );

    await runtime.activate(resolved);
    await runtime.activate(resolved);
    expect(observed).toEqual({ products: 42 });
  });

  it('rejects capability publication after initialization has completed', async () => {
    let retainedContext: RuntimeContext | undefined;
    const app = manifest('app.shell', {
      provides: [{ id: 'catalog.data', version }],
    });
    const { runtime } = setup({
      instantiate: async () => ({
        initialize: (context: RuntimeContext) => {
          retainedContext = context;
        },
        dispose: () => undefined,
      }),
    });

    await runtime.activate(plan(module(app)));
    expect(() =>
      retainedContext?.publishCapability({
        id: 'catalog.data',
        version,
        value: {},
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_CAPABILITY_PUBLICATION' }));
  });

  it('grants host capabilities only when explicitly resolved by the plan', async () => {
    const hostBinding: CapabilityBinding = { id: 'host.clock', version, value: () => 123 };
    let observed: unknown;
    const app = manifest('app.shell', {
      requires: [
        {
          id: 'host.clock',
          version: {
            lower: { version, inclusive: true },
            upper: { version, inclusive: true },
          },
        },
      ],
    });
    const { runtime } = setup({
      hostCapabilities: [hostBinding],
      instantiate: async () => ({
        initialize: (context: RuntimeContext) => {
          observed = context.capabilities.get('host.clock')?.value;
        },
        dispose: () => undefined,
      }),
    });

    await runtime.activate(
      plan(
        module(app, [
          {
            kind: 'capability',
            capabilityId: 'host.clock',
            provider: { kind: 'host' },
          },
        ]),
      ),
    );
    expect(observed).toBe(hostBinding.value);
  });

  it('rejects undeclared capability publication and cleans up', async () => {
    const dispose = vi.fn();
    const { runtime } = setup({
      instantiate: async () => ({
        initialize: (context: RuntimeContext) => {
          context.publishCapability({ id: 'not.declared', version, value: true });
        },
        dispose,
      }),
    });

    await expect(runtime.activate(plan(module(manifest('app.shell'))))).rejects.toThrowError(
      expect.objectContaining({ code: 'INVALID_CAPABILITY_PUBLICATION' }),
    );
    expect(dispose).toHaveBeenCalledOnce();
    expect(runtime.inspect('app.shell')).toHaveLength(0);
  });
});

describe('FMRRuntime lifecycle and diagnostics', () => {
  it('replaces an unmounted generation only after the new generation initializes', async () => {
    const initialized: string[] = [];
    const disposed: string[] = [];
    const { runtime } = setup({
      instantiate: (loaded) => ({
        initialize: () => {
          initialized.push(loaded.manifest.artifact.id);
        },
        dispose: () => {
          disposed.push(loaded.manifest.artifact.id);
        },
      }),
    });
    const first = manifest('app.shell');
    const next = { ...first, artifact: { ...first.artifact, id: 'app-shell-v2' } };

    await runtime.activate(plan(module(first)));
    await runtime.replace(plan(module(next)));

    expect(initialized).toEqual(['app.shell-artifact', 'app-shell-v2']);
    expect(disposed).toEqual(['app.shell-artifact']);
    expect(runtime.inspect('app.shell')).toMatchObject([
      { artifactId: 'app-shell-v2', generation: 2, state: 'ready' },
    ]);
  });

  it('rejects replacing a provider while active dependents retain its generation', async () => {
    const { runtime } = setup();
    const provider = manifest('shared.core');
    const app = manifest('app.shell');

    await runtime.activate(
      plan(module(provider), module(app, [{ kind: 'module', moduleId: 'shared.core' }])),
    );
    const nextProvider = {
      ...provider,
      artifact: { ...provider.artifact, id: 'shared-core-v2' },
    };

    await expect(runtime.replace(plan(module(nextProvider)))).rejects.toThrowError(
      expect.objectContaining({ code: 'REPLACEMENT_FAILED' }),
    );
    expect(runtime.inspect('shared.core')).toMatchObject([
      { artifactId: 'shared.core-artifact', generation: 1, state: 'ready' },
    ]);
  });

  it('keeps the previous generation active when replacement preparation fails', async () => {
    const disposed: string[] = [];
    const { runtime } = setup({
      instantiate: (loaded) => ({
        initialize: () => undefined,
        prepare: () => {
          if (loaded.manifest.artifact.id === 'app-shell-v2') {
            throw new Error('preparation rejected');
          }
        },
        dispose: () => {
          disposed.push(loaded.manifest.artifact.id);
        },
      }),
    });
    const first = manifest('app.shell');
    const next = { ...first, artifact: { ...first.artifact, id: 'app-shell-v2' } };

    await runtime.activate(plan(module(first)));
    await expect(runtime.replace(plan(module(next)))).rejects.toThrowError(
      expect.objectContaining({ code: 'REPLACEMENT_FAILED' }),
    );

    expect(runtime.inspect('app.shell')).toMatchObject([
      { artifactId: 'app.shell-artifact', generation: 1, state: 'ready' },
    ]);
    expect(disposed).toEqual(['app-shell-v2']);

    const recovered = { ...first, artifact: { ...first.artifact, id: 'app-shell-v3' } };

    await runtime.replace(plan(module(recovered)));
    expect(runtime.inspect('app.shell')).toMatchObject([
      { artifactId: 'app-shell-v3', generation: 3, state: 'ready' },
    ]);
  });

  it('atomically hands a mounted generation to its replacement before retiring the old one', async () => {
    const calls: string[] = [];
    const oldHandle = { value: 'old-mounted' };
    const newHandle = { value: 'new-mounted' };
    const adapter: ModuleAdapter = {
      id: 'dom',
      contractVersion: 1,
      capabilities: { mount: true, atomicReplacement: true },
      instantiate: (loaded) => ({
        initialize: () => {
          calls.push(`initialize:${loaded.manifest.artifact.id}`);
        },
        dispose: () => {
          calls.push(`dispose:${loaded.manifest.artifact.id}`);
        },
      }),
      prepareMount: async (_instance, target) => {
        calls.push(`prepare:${target.id}`);

        return { value: target.id };
      },
      commitMount: async (_prepared: PreparedMount, previous: MountedHandle | undefined) => {
        calls.push(`commit:${previous === undefined ? 'initial' : 'replacement'}`);

        return previous === undefined
          ? { active: oldHandle }
          : { active: newHandle, retired: previous };
      },
      abortMount: async () => {
        calls.push('abort');
      },
      releaseMount: async (mounted) => {
        calls.push(`release:${mounted.value}`);
      },
    };
    const { runtime } = setup({ adapter });
    const first = manifest('app.shell', { adapter: 'dom' });
    const next = { ...first, artifact: { ...first.artifact, id: 'app-shell-v2' } };
    const target = { id: 'root', value: {} };

    await runtime.activate(plan(module(first)), {
      mountTargets: new Map([['app.shell', target]]),
    });
    await runtime.replace(plan(module(next)));

    expect(calls).toEqual([
      'initialize:app.shell-artifact',
      'prepare:root',
      'commit:initial',
      'initialize:app-shell-v2',
      'prepare:root',
      'commit:replacement',
      'release:old-mounted',
      'dispose:app.shell-artifact',
    ]);
    expect(runtime.inspect('app.shell')).toMatchObject([
      { artifactId: 'app-shell-v2', generation: 2, state: 'mounted', mountTargetId: 'root' },
    ]);
  });

  it('keeps the previous mount active when atomic commit rejects', async () => {
    const oldHandle = { value: 'old-mounted' };
    const abortMount = vi.fn(async () => undefined);
    const releaseMount = vi.fn(async () => undefined);
    const disposed: string[] = [];
    const adapter: ModuleAdapter = {
      id: 'dom',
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
        if (previous !== undefined) {
          throw new Error('atomic handoff rejected');
        }

        return { active: oldHandle };
      },
      abortMount,
      releaseMount,
    };
    const { runtime } = setup({ adapter });
    const first = manifest('app.shell', { adapter: 'dom' });
    const next = { ...first, artifact: { ...first.artifact, id: 'app-shell-v2' } };
    const target = { id: 'root', value: {} };

    await runtime.activate(plan(module(first)), {
      mountTargets: new Map([['app.shell', target]]),
    });
    await expect(runtime.replace(plan(module(next)))).rejects.toThrowError(
      expect.objectContaining({ code: 'REPLACEMENT_FAILED' }),
    );

    expect(runtime.inspect('app.shell')).toMatchObject([
      { artifactId: 'app.shell-artifact', generation: 1, state: 'mounted' },
    ]);
    expect(abortMount).toHaveBeenCalledOnce();
    expect(releaseMount).not.toHaveBeenCalled();
    expect(disposed).toEqual(['app-shell-v2']);
  });

  it('rejects mounted replacement before loading when the adapter is not atomic', async () => {
    const load = vi.fn(async (request: LoadRequest) => ({
      manifest: request.manifest,
      value: {},
    }));
    const adapter: ModuleAdapter = {
      id: 'dom',
      contractVersion: 1,
      capabilities: { mount: true, atomicReplacement: false },
      instantiate: async () => ({ initialize: () => undefined, dispose: () => undefined }),
      prepareMount: async () => ({ value: 'prepared' }),
      commitMount: async () => ({ active: { value: 'mounted' } }),
      abortMount: async () => undefined,
      releaseMount: async () => undefined,
    };
    const { runtime } = setup({ adapter, load });
    const first = manifest('app.shell', { adapter: 'dom' });
    const next = { ...first, artifact: { ...first.artifact, id: 'app-shell-v2' } };

    await runtime.activate(plan(module(first)), {
      mountTargets: new Map([['app.shell', { id: 'root', value: {} }]]),
    });
    const loadCount = load.mock.calls.length;

    await expect(runtime.replace(plan(module(next)))).rejects.toThrowError(
      expect.objectContaining({ code: 'REPLACEMENT_FAILED' }),
    );
    expect(load).toHaveBeenCalledTimes(loadCount);
    expect(runtime.inspect('app.shell')).toMatchObject([
      { artifactId: 'app.shell-artifact', generation: 1, state: 'mounted' },
    ]);
  });

  it('retains a retired generation when mount release fails and retries cleanup separately', async () => {
    const released: string[] = [];
    const disposed: string[] = [];
    const oldHandle = { value: 'old-mounted' };
    const newHandle = { value: 'new-mounted' };
    const releaseMount = vi.fn(async (mounted: { readonly value: unknown }) => {
      released.push(String(mounted.value));

      if (
        mounted === oldHandle &&
        released.filter((value) => value === 'old-mounted').length === 1
      ) {
        throw new Error('temporary release failure');
      }
    });
    const adapter: ModuleAdapter = {
      id: 'dom',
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
    const first = manifest('app.shell', { adapter: 'dom' });
    const next = { ...first, artifact: { ...first.artifact, id: 'app-shell-v2' } };
    const target = { id: 'root', value: {} };

    await runtime.activate(plan(module(first)), {
      mountTargets: new Map([['app.shell', target]]),
    });
    await runtime.replace(plan(module(next)));

    expect(runtime.inspect('app.shell')).toMatchObject([
      {
        artifactId: 'app-shell-v2',
        generation: 2,
        ownership: 'current',
        state: 'mounted',
      },
      {
        artifactId: 'app.shell-artifact',
        generation: 1,
        ownership: 'retired',
        state: 'failed',
        cleanup: {
          mount: 'published',
          module: 'pending',
          resources: 'pending',
          retryable: true,
        },
      },
    ]);
    expect(runtime.snapshot().instances).toHaveLength(2);
    expect(disposed).not.toContain('app.shell-artifact');

    const reports = await runtime.retryRetired('app.shell');

    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ mountReleased: true, moduleDisposed: true, failures: [] });
    expect(disposed).toContain('app.shell-artifact');
    expect(runtime.inspect('app.shell')[0]?.artifactId).toBe('app-shell-v2');
  });
  it('keeps old dependency providers pinned until failed retirement is collected', async () => {
    const oldHandle = { value: 'old-mounted' };
    const newHandle = { value: 'new-mounted' };
    let releaseAttempts = 0;
    const adapter: ModuleAdapter = {
      id: 'dom',
      contractVersion: 1,
      capabilities: { mount: true, atomicReplacement: true },
      instantiate: async () => ({ initialize: () => undefined, dispose: () => undefined }),
      prepareMount: async () => ({ value: 'prepared' }),
      commitMount: async (_prepared: PreparedMount, previous: MountedHandle | undefined) =>
        previous === undefined ? { active: oldHandle } : { active: newHandle, retired: previous },
      abortMount: async () => undefined,
      releaseMount: async (mounted) => {
        if (mounted === oldHandle && releaseAttempts++ === 0) {
          throw new Error('temporary retired mount release failure');
        }
      },
    };
    const { runtime } = setup({ adapter });
    const provider = manifest('shared.core');
    const first = manifest('app.shell', { adapter: 'dom' });
    const dependent = module(first, [{ kind: 'module', moduleId: 'shared.core' }]);
    const next = { ...first, artifact: { ...first.artifact, id: 'app-shell-v2' } };

    await runtime.activate(plan(module(provider), dependent), {
      mountTargets: new Map([['app.shell', { id: 'root', value: {} }]]),
    });
    await runtime.replace(plan(module(next)));

    await expect(runtime.dispose('shared.core')).rejects.toThrowError(
      expect.objectContaining({ code: 'INVALID_TRANSITION' }),
    );
    await runtime.retryRetired('app.shell');
    await expect(runtime.dispose('shared.core')).resolves.toMatchObject({ moduleDisposed: true });
  });

  it('mounts through adapter hooks, updates and disposes in order', async () => {
    const calls: string[] = [];
    const adapter: ModuleAdapter = {
      id: 'dom',
      contractVersion: 1,
      capabilities: { mount: true, atomicReplacement: false },
      instantiate: async () => ({
        initialize: () => {
          calls.push('initialize');
        },
        update: () => {
          calls.push('update');
        },
        dispose: () => {
          calls.push('dispose');
        },
      }),
      prepareMount: async () => {
        calls.push('prepare');

        return { value: 'prepared' };
      },
      commitMount: async () => {
        calls.push('commit');

        return { active: { value: 'mounted' } };
      },
      abortMount: async () => {
        calls.push('abort');
      },
      releaseMount: async () => {
        calls.push('release');
      },
    };
    const { runtime } = setup({ adapter });
    const app = manifest('app.shell', { adapter: 'dom' });

    await runtime.activate(plan(module(app)), {
      mountTargets: new Map([['app.shell', { id: 'root', value: {} }]]),
    });
    expect(runtime.inspect('app.shell')[0]?.state).toBe('mounted');
    await runtime.update('app.shell', { value: { revision: 2 } });
    expect(runtime.inspect('app.shell')[0]?.state).toBe('mounted');
    const report = await runtime.dispose('app.shell');

    expect(calls).toEqual(['initialize', 'prepare', 'commit', 'update', 'release', 'dispose']);
    expect(report).toMatchObject({ mountReleased: true, moduleDisposed: true, failures: [] });
    expect(runtime.inspect('app.shell')).toHaveLength(0);
  });

  it('retries a failed mount release before disposing the module', async () => {
    const releaseMount = vi
      .fn()
      .mockRejectedValueOnce(new Error('temporary adapter failure'))
      .mockResolvedValue(undefined);
    const dispose = vi.fn();
    const adapter: ModuleAdapter = {
      id: 'dom',
      contractVersion: 1,
      capabilities: { mount: true, atomicReplacement: false },
      instantiate: async () => ({ initialize: () => undefined, dispose }),
      prepareMount: async () => ({ value: 'prepared' }),
      commitMount: async () => ({ active: { value: 'mounted' } }),
      abortMount: async () => undefined,
      releaseMount,
    };
    const { runtime } = setup({ adapter });

    await runtime.activate(plan(module(manifest('app.shell', { adapter: 'dom' }))), {
      mountTargets: new Map([['app.shell', { id: 'root', value: {} }]]),
    });

    const first = await runtime.dispose('app.shell');

    expect(first.mountReleased).toBe(false);
    expect(first.moduleDisposed).toBe(false);
    expect(dispose).not.toHaveBeenCalled();
    expect(runtime.inspect('app.shell')[0]?.state).toBe('failed');
    expect(runtime.diagnostics.events().at(-1)?.error?.retryable).toBe(true);

    const second = await runtime.dispose('app.shell');

    expect(second.mountReleased).toBe(true);
    expect(second.moduleDisposed).toBe(true);
    expect(second.failures).toHaveLength(0);
    expect(releaseMount).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledOnce();
    expect(runtime.inspect('app.shell')).toHaveLength(0);
  });

  it('uses a fresh cleanup signal after aborting the module lifetime signal', async () => {
    let moduleCleanupAborted = true;
    let resourceCleanupAborted = true;
    const { runtime } = setup({
      instantiate: async () => ({
        initialize: (context: RuntimeContext) => {
          context.resources.add((cleanupContext) => {
            resourceCleanupAborted = cleanupContext.signal.aborted;
          });
        },
        dispose: (context: RuntimeContext) => {
          moduleCleanupAborted = context.signal.aborted;
        },
      }),
    });

    await runtime.activate(plan(module(manifest('app.shell'))));

    await runtime.dispose('app.shell');

    expect(moduleCleanupAborted).toBe(false);
    expect(resourceCleanupAborted).toBe(false);
  });

  it('retains a prepared mount when abort fails and retries it during disposal', async () => {
    const abortMount = vi
      .fn()
      .mockRejectedValueOnce(new Error('abort attempt one'))
      .mockRejectedValueOnce(new Error('abort attempt two'))
      .mockResolvedValue(undefined);
    const dispose = vi.fn();
    const adapter: ModuleAdapter = {
      id: 'dom',
      contractVersion: 1,
      capabilities: { mount: true, atomicReplacement: false },
      instantiate: async () => ({ initialize: () => undefined, dispose }),
      prepareMount: async () => ({ value: 'prepared' }),
      commitMount: async () => {
        throw new Error('commit failed');
      },
      abortMount,
      releaseMount: async () => undefined,
    };
    const { runtime } = setup({ adapter });
    const resolved = plan(module(manifest('app.shell', { adapter: 'dom' })));

    await expect(
      runtime.activate(resolved, {
        mountTargets: new Map([['app.shell', { id: 'root', value: {} }]]),
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: 'MOUNT_FAILED' }));
    expect(runtime.inspect('app.shell')[0]?.state).toBe('failed');
    expect(dispose).not.toHaveBeenCalled();

    const report = await runtime.dispose('app.shell');

    expect(report).toMatchObject({ mountReleased: true, moduleDisposed: true, failures: [] });
    expect(abortMount).toHaveBeenCalledTimes(3);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('continues module and resource disposal after independent cleanup failures', async () => {
    const { runtime } = setup({
      instantiate: async () => ({
        initialize: (context: RuntimeContext) => {
          context.resources.add(() => {
            throw new Error('resource failed');
          });
        },
        dispose: () => {
          throw new Error('module failed');
        },
      }),
    });

    await runtime.activate(plan(module(manifest('app.shell'))));

    const report = await runtime.dispose('app.shell');

    expect(report.moduleDisposed).toBe(false);
    expect(report.resources.failures).toHaveLength(1);
    expect(report.failures).toHaveLength(2);
    expect(runtime.inspect('app.shell')[0]?.state).toBe('failed');
  });

  it('continues best-effort disposal when one dependent cannot be disposed', async () => {
    const { runtime } = setup({
      instantiate: async (loaded) => ({
        initialize: () => undefined,
        dispose: () => {
          if (loaded.manifest.id === 'app.shell') {
            throw new Error('dependent cleanup failed');
          }
        },
      }),
    });

    await runtime.activate(
      plan(
        module(manifest('shared.core')),
        module(manifest('app.shell'), [{ kind: 'module', moduleId: 'shared.core' }]),
      ),
    );

    const reports = await runtime.disposeAll();

    expect(reports).toHaveLength(2);
    expect(reports[0]?.failures).toHaveLength(1);
    expect(reports[1]?.failures[0]?.error.code).toBe('INVALID_TRANSITION');
    expect(runtime.inspect('app.shell')[0]?.state).toBe('failed');
    expect(runtime.inspect('shared.core')[0]?.state).toBe('ready');
  });

  it('bounds diagnostics and isolates listener failures', async () => {
    const { runtime } = setup({ maxEvents: 1, maxTraces: 1 });

    runtime.diagnostics.subscribe(() => {
      throw new Error('observer failed');
    });
    await runtime.activate(plan(module(manifest('app.shell'))));
    const snapshot = runtime.snapshot();

    expect(snapshot.droppedEvents).toBeGreaterThan(0);
    expect(runtime.diagnostics.events()).toHaveLength(1);
    expect(snapshot.instances).toHaveLength(1);
    expect(snapshot.sequence).toBeGreaterThan(0);
  });

  it('records bounded traces with completed phase events', async () => {
    const { runtime } = setup({
      maxTraces: 1,
      instantiate: async () => ({
        initialize: () => undefined,
        update: () => undefined,
        dispose: () => undefined,
      }),
    });
    const observed: string[] = [];

    runtime.diagnostics.subscribe((event) => {
      observed.push(event.traceId);
    });
    await runtime.activate(plan(module(manifest('app.shell'))));
    const firstTraceId = observed[0];

    if (firstTraceId === undefined) {
      throw new Error('activation did not emit diagnostics');
    }

    const trace = runtime.getTrace(firstTraceId);

    expect(trace?.complete).toBe(true);
    expect(trace?.events.map((event) => event.phase)).toEqual(
      expect.arrayContaining(['load', 'instantiate', 'initialize', 'complete']),
    );

    await runtime.update('app.shell', {});
    expect(runtime.getTrace(firstTraceId)).toBeUndefined();
  });

  it('shuts down idempotently and rejects new lifecycle operations', async () => {
    const { runtime } = setup();

    await runtime.activate(plan(module(manifest('app.shell'))));

    const firstShutdown = runtime.shutdown();
    const secondShutdown = runtime.shutdown();

    expect(secondShutdown).toBe(firstShutdown);
    await expect(firstShutdown).resolves.toMatchObject([
      { mountReleased: true, moduleDisposed: true, failures: [] },
    ]);
    expect(runtime.shutdown()).toBe(firstShutdown);
    expect(runtime.inspect('app.shell')).toHaveLength(0);

    await expect(runtime.activate(plan(module(manifest('next.module'))))).rejects.toThrowError(
      expect.objectContaining({ code: 'RUNTIME_SHUTTING_DOWN' }),
    );
    await expect(runtime.update('app.shell', {})).rejects.toThrowError(
      expect.objectContaining({ code: 'RUNTIME_SHUTTING_DOWN' }),
    );

    expect(runtime.snapshot().instances).toHaveLength(0);
  });

  it('aborts admitted loading and waits for it to settle before disposing', async () => {
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let loadSignal: AbortSignal | undefined;
    let releaseAbort!: () => void;
    const abortCleanup = new Promise<void>((resolve) => {
      releaseAbort = resolve;
    });
    const { runtime } = setup({
      load: (_request, signal) =>
        new Promise<never>((_resolve, reject) => {
          loadSignal = signal;
          markStarted();
          signal.addEventListener(
            'abort',
            () => {
              void abortCleanup.then(() => reject(new Error('load aborted')), reject);
            },
            { once: true },
          );
        }),
    });

    const activation = runtime.activate(plan(module(manifest('app.shell'))));

    await started;

    const shutdown = runtime.shutdown();
    let shutdownSettled = false;

    void shutdown.then(
      () => {
        shutdownSettled = true;
      },
      () => {
        shutdownSettled = true;
      },
    );

    expect(loadSignal?.aborted).toBe(true);
    await Promise.resolve();
    expect(shutdownSettled).toBe(false);
    releaseAbort();
    await expect(runtime.activate(plan(module(manifest('late.module'))))).rejects.toThrowError(
      expect.objectContaining({ code: 'RUNTIME_SHUTTING_DOWN' }),
    );
    await expect(activation).rejects.toThrowError(
      expect.objectContaining({ code: 'OPERATION_CANCELLED' }),
    );
    await expect(shutdown).resolves.toHaveLength(0);
    expect(runtime.inspect('app.shell')).toHaveLength(0);
  });

  it('does not start later plan modules after shutdown begins mid-activation', async () => {
    const load = vi.fn(async (request: LoadRequest) => ({
      manifest: request.manifest,
      value: {},
    }));
    const { runtime } = setup({ load });
    let shutdown: ReturnType<FMRRuntime['shutdown']> | undefined;

    runtime.diagnostics.subscribe((event) => {
      if (event.moduleId === 'first.module' && event.phase === 'complete') {
        shutdown = runtime.shutdown();
      }
    });

    await expect(
      runtime.activate(plan(module(manifest('first.module')), module(manifest('second.module')))),
    ).rejects.toThrowError(expect.objectContaining({ code: 'OPERATION_CANCELLED' }));

    if (shutdown === undefined) {
      throw new Error('shutdown was not requested by the diagnostics listener');
    }

    await expect(shutdown).resolves.toHaveLength(1);
    expect(load).toHaveBeenCalledOnce();
    expect(runtime.snapshot().instances).toHaveLength(0);
  });

  it('keeps disposeAll non-terminal while shutdown permanently closes admission', async () => {
    const { runtime } = setup();

    await runtime.activate(plan(module(manifest('first.module'))));
    await runtime.disposeAll();
    await expect(runtime.activate(plan(module(manifest('second.module'))))).resolves.toHaveLength(
      1,
    );
    await runtime.shutdown();

    await expect(runtime.activate(plan(module(manifest('third.module'))))).rejects.toThrowError(
      expect.objectContaining({ code: 'RUNTIME_SHUTTING_DOWN' }),
    );
  });

  it('allows retry-safe adapter cleanup after shutdown without repeating one-shot hooks', async () => {
    const releaseMount = vi
      .fn()
      .mockRejectedValueOnce(new Error('first release failed'))
      .mockResolvedValue(undefined);
    const dispose = vi.fn();
    const adapter: ModuleAdapter = {
      id: 'dom',
      contractVersion: 1,
      capabilities: { mount: true, atomicReplacement: false },
      instantiate: async () => ({ initialize: () => undefined, dispose }),
      prepareMount: async () => ({ value: 'prepared' }),
      commitMount: async () => ({ active: { value: 'mounted' } }),
      abortMount: async () => undefined,
      releaseMount,
    };
    const { runtime } = setup({ adapter });
    const resolved = plan(module(manifest('app.shell', { adapter: 'dom' })));

    await runtime.activate(resolved, {
      mountTargets: new Map([['app.shell', { id: 'root', value: {} }]]),
    });

    const shutdown = runtime.shutdown();
    const shutdownReports = await shutdown;

    expect(shutdownReports[0]?.mountReleased).toBe(false);
    expect(shutdownReports[0]?.moduleDisposed).toBe(false);
    expect(runtime.inspect('app.shell')[0]?.cleanup).toMatchObject({
      mount: 'published',
      module: 'pending',
      retryable: true,
    });

    const retryReport = await runtime.dispose('app.shell');

    expect(retryReport).toMatchObject({
      mountReleased: true,
      moduleDisposed: true,
      failures: [],
    });
    expect(releaseMount).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledOnce();
    expect(runtime.inspect('app.shell')).toHaveLength(0);
    expect(runtime.shutdown()).toBe(shutdown);
  });

  it('keeps diagnostics readable and retains failed cleanup ownership after shutdown', async () => {
    const dispose = vi.fn(() => {
      throw new Error('dispose failed');
    });
    const { runtime } = setup({
      instantiate: async () => ({ initialize: () => undefined, dispose }),
    });

    await runtime.activate(plan(module(manifest('app.shell'))));
    const reports = await runtime.shutdown();

    expect(reports).toHaveLength(1);
    expect(reports[0]?.moduleDisposed).toBe(false);
    expect(runtime.inspect('app.shell')[0]).toMatchObject({
      state: 'failed',
      ownership: 'current',
      cleanup: { module: 'failed' },
    });
    expect(runtime.snapshot().instances).toHaveLength(1);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('reports missing modules and makes absent-module disposal idempotent', async () => {
    const { runtime } = setup();

    await expect(runtime.update('app.missing', {})).rejects.toThrowError(
      expect.objectContaining({ code: 'MODULE_NOT_FOUND' }),
    );
    await expect(runtime.dispose('app.missing')).resolves.toMatchObject({
      mountReleased: true,
      moduleDisposed: true,
      failures: [],
    });
  });
});
