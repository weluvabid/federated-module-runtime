import { Mutex } from 'async-mutex';
import type {
  CapabilityAccess,
  CapabilityBinding,
  CapabilityId,
  Generation,
  InstanceDisposalFailure,
  InstanceDisposalReport,
  ModuleAdapter,
  ModuleId,
  ModuleInstance,
  ModuleInstanceSnapshot,
  ModuleLifecycleState,
  ModuleUpdate,
  MountCommitResult,
  MountTarget,
  PreparedMount,
  ResolvedModule,
  ResolvedPlan,
  ResourceCleanupContext,
  RuntimeContext,
  RuntimeDiagnostics,
  RuntimeError,
  RuntimeEvent,
  RuntimeSnapshot,
  RuntimeTrace,
  SemanticVersion,
} from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from './errors.js';
import type { ModuleAdapterRegistry, ModuleLoaderRegistry } from './integrations.js';
import { instantiateModule, loadModule } from './integrations.js';
import { ModuleResourceScope } from './resources.js';
import { satisfiesVersionRange, validateSemanticVersion, versionToString } from './semver.js';
import { RuntimeDiagnosticsStore } from './diagnostics.js';

export interface FMRRuntimeOptions {
  readonly runtimeId: string;
  readonly loaders: ModuleLoaderRegistry;
  readonly adapters: ModuleAdapterRegistry;
  readonly hostCapabilities?: readonly CapabilityBinding[];
  readonly maxEvents?: number;
  readonly maxTraces?: number;
  readonly idFactory?: () => string;
  readonly now?: () => number;
  readonly monotonicNow?: () => number;
}

export interface ActivationOptions {
  /** Mount selected modules during activation. Missing entries remain initialized but unmounted. */
  readonly mountTargets?: ReadonlyMap<ModuleId, MountTarget>;
}

interface MutexEntry {
  readonly mutex: Mutex;
  references: number;
}

type MountableAdapter = Extract<ModuleAdapter, { readonly capabilities: { readonly mount: true } }>;

function isMountableAdapter(adapter: ModuleAdapter): adapter is MountableAdapter {
  return adapter.capabilities.mount;
}

interface RuntimeInstanceRecord {
  readonly manifest: ResolvedModule['manifest'];
  readonly instanceId: string;
  readonly generation: Generation;
  readonly controller: AbortController;
  readonly resources: ModuleResourceScope;
  readonly context: RuntimeContext;
  readonly instance: ModuleInstance;
  readonly adapter: ModuleAdapter;
  readonly capabilities: Map<CapabilityId, CapabilityBinding>;
  readonly providerIds: readonly ModuleId[];
  state: ModuleLifecycleState;
  moduleDisposeAttempted: boolean;
  moduleDisposed: boolean;
  moduleDisposeFailure?: InstanceDisposalFailure;
  resourceReport?: Awaited<ReturnType<ModuleResourceScope['dispose']>>;
  preparedMount?: PreparedMount;
  mountTarget?: MountTarget;
  mountedHandle?: { readonly value: unknown };
}

const TRANSITIONS: Readonly<Record<ModuleLifecycleState, readonly ModuleLifecycleState[]>> = {
  created: ['initializing', 'failed', 'disposing'],
  initializing: ['ready', 'failed', 'disposing'],
  ready: ['preparing', 'updating', 'failed', 'disposing'],
  preparing: ['prepared', 'failed', 'disposing'],
  prepared: ['mounting', 'failed', 'disposing'],
  mounting: ['mounted', 'failed', 'disposing'],
  mounted: ['updating', 'failed', 'disposing'],
  updating: ['ready', 'mounted', 'failed', 'disposing'],
  failed: ['disposing'],
  disposing: ['failed', 'disposed'],
  disposed: [],
};

const EMPTY_RESOURCE_REPORT = Object.freeze({
  attempted: 0,
  disposed: 0,
  failures: Object.freeze([]),
});

function runtimeError(
  code: ConstructorParameters<typeof FMRRuntimeError>[0]['code'],
  origin: ConstructorParameters<typeof FMRRuntimeError>[0]['origin'],
  message: string,
  moduleId?: ModuleId,
  cause?: unknown,
  phase?: string,
): FMRRuntimeError {
  return new FMRRuntimeError({
    code,
    origin,
    message,
    ...(moduleId === undefined ? {} : { moduleId }),
    ...(cause === undefined ? {} : { cause }),
    ...(phase === undefined ? {} : { phase }),
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOpaqueToken(value: unknown): value is { readonly value: unknown } {
  return isObject(value) && Object.hasOwn(value, 'value');
}

function sameVersion(left: SemanticVersion, right: SemanticVersion): boolean {
  return versionToString(left) === versionToString(right);
}

function createCleanupRuntimeContext(context: RuntimeContext): RuntimeContext {
  return Object.freeze({
    ...context,
    signal: new AbortController().signal,
  });
}

function freezeVersion(version: SemanticVersion): SemanticVersion {
  return Object.freeze({
    major: version.major,
    minor: version.minor,
    patch: version.patch,
    ...(version.prerelease === undefined
      ? {}
      : { prerelease: Object.freeze([...version.prerelease]) }),
  });
}

function validatePositiveInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`${label} must be a positive safe integer`);
  }
}

/**
 * Lifecycle coordinator. It owns sequencing and publication; loaders and adapters own only
 * acquisition and framework translation. Per-module async exclusion is delegated to async-mutex.
 */
export class FMRRuntime {
  readonly runtimeId: string;
  readonly diagnostics: RuntimeDiagnostics;
  readonly #loaders: ModuleLoaderRegistry;
  readonly #adapters: ModuleAdapterRegistry;
  readonly #hostCapabilities = new Map<CapabilityId, CapabilityBinding>();
  readonly #instances = new Map<ModuleId, RuntimeInstanceRecord>();
  readonly #dependents = new Map<ModuleId, Set<ModuleId>>();
  readonly #generations = new Map<ModuleId, number>();
  readonly #controllers = new Map<ModuleId, AbortController>();
  readonly #disposeRequested = new Set<ModuleId>();
  readonly #mutexes = new Map<ModuleId, MutexEntry>();
  readonly #idFactory: () => string;
  readonly #now: () => number;
  readonly #monotonicNow: () => number;
  readonly #diagnosticsStore: RuntimeDiagnosticsStore;

  constructor(options: FMRRuntimeOptions) {
    if (
      typeof options.runtimeId !== 'string' ||
      options.runtimeId.length === 0 ||
      options.runtimeId.length > 128
    ) {
      throw new TypeError('runtimeId must be a non-empty string of at most 128 characters');
    }

    this.runtimeId = options.runtimeId;
    this.#loaders = options.loaders;
    this.#adapters = options.adapters;
    this.#idFactory = options.idFactory ?? (() => globalThis.crypto.randomUUID());
    this.#now = options.now ?? Date.now;
    this.#monotonicNow = options.monotonicNow ?? (() => globalThis.performance.now());

    const maxEvents = options.maxEvents ?? 1_000;
    const maxTraces = options.maxTraces ?? 100;

    validatePositiveInteger(maxEvents, 'maxEvents');
    validatePositiveInteger(maxTraces, 'maxTraces');

    for (const binding of options.hostCapabilities ?? []) {
      this.#registerHostCapability(binding);
    }

    this.#diagnosticsStore = new RuntimeDiagnosticsStore({
      runtimeId: this.runtimeId,
      maxEvents,
      maxTraces,
      now: this.#now,
    });
    this.diagnostics = this.#diagnosticsStore;
  }

  /**
   * Activates a resolved plan in dependency-first order. Earlier successful modules remain
   * active if a later activation fails.
   */
  async activate(
    plan: ResolvedPlan,
    options: ActivationOptions = {},
  ): Promise<readonly ModuleInstanceSnapshot[]> {
    if (!isObject(plan) || !Array.isArray(plan.modules)) {
      throw runtimeError('DEPENDENCY_CONFLICT', 'runtime', 'resolved plan is invalid');
    }

    for (const resolved of plan.modules) {
      for (const dependency of resolved.dependencies) {
        const providerId =
          dependency.kind === 'module'
            ? dependency.moduleId
            : dependency.provider.kind === 'module'
              ? dependency.provider.moduleId
              : undefined;
        const provider = providerId === undefined ? undefined : this.#instances.get(providerId);

        if (
          providerId !== undefined &&
          (!provider || (provider.state !== 'ready' && provider.state !== 'mounted'))
        ) {
          throw runtimeError(
            'DEPENDENCY_CONFLICT',
            'runtime',
            `cannot activate '${resolved.manifest.id}' before dependency '${providerId}'`,
            resolved.manifest.id,
            undefined,
            'dependency-check',
          );
        }
      }

      await this.#activateResolved(resolved, options.mountTargets?.get(resolved.manifest.id));
    }

    return this.#snapshotInstances();
  }

  /** Mounts an initialized instance through its selected adapter. */
  async mount(moduleId: ModuleId, target: MountTarget): Promise<ModuleInstanceSnapshot> {
    return this.#withModuleLock(moduleId, async () => {
      if (this.#disposeRequested.has(moduleId)) {
        throw runtimeError(
          'OPERATION_CANCELLED',
          'runtime',
          `mount of '${moduleId}' was cancelled by disposal`,
          moduleId,
        );
      }

      const record = this.#requireInstance(moduleId);
      const traceId = this.#newId();
      const operationId = this.#newId();
      const startedAt = this.#monotonicNow();

      this.#diagnosticsStore.beginTrace(traceId);
      this.#emit(traceId, operationId, moduleId, record, 'mount', 'start', 'success');

      try {
        await this.#mountRecord(record, target);
        this.#emit(
          traceId,
          operationId,
          moduleId,
          record,
          'mount',
          'commit',
          'success',
          undefined,
          this.#monotonicNow() - startedAt,
        );

        return this.#snapshotRecord(record);
      } catch (cause) {
        const error =
          cause instanceof FMRRuntimeError
            ? cause
            : runtimeError(
                'MOUNT_FAILED',
                'adapter',
                `mount failed for '${moduleId}'`,
                moduleId,
                cause,
                'mount',
              );

        if (
          record.state === 'preparing' ||
          record.state === 'prepared' ||
          record.state === 'mounting'
        ) {
          this.#failRecord(record);
        }

        this.#emit(
          traceId,
          operationId,
          moduleId,
          record,
          'mount',
          'commit',
          'failure',
          error.toRuntimeError(),
          this.#monotonicNow() - startedAt,
        );
        throw error;
      } finally {
        this.#diagnosticsStore.completeTrace(traceId);
        this.#refreshSnapshots();
      }
    });
  }

  /** Updates a ready or mounted instance under per-module lifecycle exclusion. */
  async update(moduleId: ModuleId, update: ModuleUpdate): Promise<ModuleInstanceSnapshot> {
    return this.#withModuleLock(moduleId, async () => {
      if (this.#disposeRequested.has(moduleId)) {
        throw runtimeError(
          'OPERATION_CANCELLED',
          'runtime',
          `update of '${moduleId}' was cancelled by disposal`,
          moduleId,
        );
      }

      const record = this.#requireInstance(moduleId);
      const previousState = record.state;

      if (previousState !== 'ready' && previousState !== 'mounted') {
        throw runtimeError(
          'INVALID_TRANSITION',
          'runtime',
          `cannot update '${moduleId}' from state '${previousState}'`,
          moduleId,
        );
      }

      if (typeof record.instance.update !== 'function') {
        throw runtimeError(
          'INVALID_TRANSITION',
          'runtime',
          `module '${moduleId}' does not implement update()`,
          moduleId,
        );
      }

      const traceId = this.#newId();
      const operationId = this.#newId();
      const startedAt = this.#monotonicNow();

      this.#diagnosticsStore.beginTrace(traceId);
      this.#emit(traceId, operationId, moduleId, record, 'update', 'start', 'success');
      this.#setState(record, 'updating');

      try {
        if (record.controller.signal.aborted) {
          throw runtimeError(
            'OPERATION_CANCELLED',
            'runtime',
            `update for '${moduleId}' was cancelled`,
            moduleId,
            record.controller.signal.reason,
            'update',
          );
        }

        await record.instance.update(update, record.context);

        if (record.controller.signal.aborted) {
          throw runtimeError(
            'OPERATION_CANCELLED',
            'runtime',
            `update for '${moduleId}' completed after cancellation`,
            moduleId,
            record.controller.signal.reason,
            'update',
          );
        }

        this.#setState(record, previousState);
        this.#emit(
          traceId,
          operationId,
          moduleId,
          record,
          'update',
          'complete',
          'success',
          undefined,
          this.#monotonicNow() - startedAt,
        );

        return this.#snapshotRecord(record);
      } catch (cause) {
        const error =
          cause instanceof FMRRuntimeError
            ? cause
            : runtimeError(
                'UPDATE_FAILED',
                'module',
                `module '${moduleId}' update failed`,
                moduleId,
                cause,
                'update',
              );

        this.#failRecord(record);
        this.#emit(
          traceId,
          operationId,
          moduleId,
          record,
          'update',
          'complete',
          error.code === 'OPERATION_CANCELLED' ? 'cancelled' : 'failure',
          error.toRuntimeError(),
          this.#monotonicNow() - startedAt,
        );
        throw error;
      } finally {
        this.#diagnosticsStore.completeTrace(traceId);
        this.#refreshSnapshots();
      }
    });
  }

  /** Aborts in-flight work immediately, then serializes disposal behind that work. */
  async dispose(moduleId: ModuleId): Promise<InstanceDisposalReport> {
    const dependents = this.#dependents.get(moduleId);

    if (dependents && dependents.size > 0) {
      throw runtimeError(
        'INVALID_TRANSITION',
        'runtime',
        `cannot dispose '${moduleId}' while active dependents remain: ${[...dependents]
          .sort()
          .join(', ')}`,
        moduleId,
        undefined,
        'dependency-ownership',
      );
    }

    this.#disposeRequested.add(moduleId);
    this.#controllers.get(moduleId)?.abort('module disposal requested');

    return this.#withModuleLock(moduleId, async () => {
      const record = this.#instances.get(moduleId);

      if (!record) {
        this.#disposeRequested.delete(moduleId);

        return Object.freeze({
          mountReleased: true,
          moduleDisposed: true,
          resources: Object.freeze({ attempted: 0, disposed: 0, failures: Object.freeze([]) }),
          failures: Object.freeze([]),
        });
      }

      const traceId = this.#newId();
      const operationId = this.#newId();
      const startedAt = this.#monotonicNow();

      this.#diagnosticsStore.beginTrace(traceId);
      this.#emit(traceId, operationId, moduleId, record, 'dispose', 'start', 'success');
      this.#setState(record, 'disposing');
      const failures: InstanceDisposalFailure[] = [];
      const cleanupRuntimeContext = createCleanupRuntimeContext(record.context);
      let mountReleased = record.mountedHandle === undefined && record.preparedMount === undefined;

      if (record.preparedMount !== undefined) {
        try {
          if (!isMountableAdapter(record.adapter)) {
            throw new TypeError(`adapter '${record.adapter.id}' lost its mount capability`);
          }

          await record.adapter.abortMount(record.preparedMount, cleanupRuntimeContext);
          delete record.preparedMount;
          mountReleased = record.mountedHandle === undefined;
        } catch (cause) {
          failures.push(
            Object.freeze({
              phase: 'mount-release',
              error: runtimeError(
                'DISPOSAL_FAILED',
                'adapter',
                `adapter '${record.adapter.id}' failed to abort a prepared mount for '${moduleId}'`,
                moduleId,
                cause,
                'mount-abort',
              ).toRuntimeError(),
            }),
          );
        }
      }

      if (record.mountedHandle !== undefined) {
        try {
          if (!isMountableAdapter(record.adapter)) {
            throw new TypeError(`adapter '${record.adapter.id}' lost its mount capability`);
          }

          await record.adapter.releaseMount(record.mountedHandle, cleanupRuntimeContext);
          mountReleased = true;
          delete record.mountedHandle;
          delete record.mountTarget;
          mountReleased = record.preparedMount === undefined;
        } catch (cause) {
          failures.push(
            Object.freeze({
              phase: 'mount-release',
              error: runtimeError(
                'DISPOSAL_FAILED',
                'adapter',
                `adapter '${record.adapter.id}' failed to release mount for '${moduleId}'`,
                moduleId,
                cause,
                'mount-release',
              ).toRuntimeError(),
            }),
          );
        }
      }

      if (failures.length === 0 && !record.moduleDisposeAttempted) {
        record.moduleDisposeAttempted = true;

        try {
          await record.instance.dispose(cleanupRuntimeContext);
          record.moduleDisposed = true;
        } catch (cause) {
          record.moduleDisposeFailure = Object.freeze({
            phase: 'module-dispose',
            error: runtimeError(
              'DISPOSAL_FAILED',
              'module',
              `module '${moduleId}' dispose() failed`,
              moduleId,
              cause,
              'module-dispose',
            ).toRuntimeError(),
          });
        }
      }

      if (failures.length === 0 && record.resourceReport === undefined) {
        const resourceCleanupContext: ResourceCleanupContext = Object.freeze({
          moduleId,
          instanceId: record.instanceId,
          generation: record.generation,
          signal: cleanupRuntimeContext.signal,
        });

        record.resourceReport = await record.resources.dispose(resourceCleanupContext);
      }

      if (record.moduleDisposeFailure) {
        failures.push(record.moduleDisposeFailure);
      }

      for (const failure of record.resourceReport?.failures ?? []) {
        failures.push(Object.freeze({ phase: 'module-dispose', error: failure.error }));
      }

      const report: InstanceDisposalReport = Object.freeze({
        mountReleased,
        moduleDisposed: record.moduleDisposed,
        resources: record.resourceReport ?? EMPTY_RESOURCE_REPORT,
        failures: Object.freeze(failures),
      });

      if (failures.length === 0) {
        this.#setState(record, 'disposed');
        this.#instances.delete(moduleId);
        this.#releaseProviderPins(moduleId, record.providerIds);

        if (this.#controllers.get(moduleId) === record.controller) {
          this.#controllers.delete(moduleId);
        }
      } else {
        this.#setState(record, 'failed');
      }

      this.#disposeRequested.delete(moduleId);
      this.#refreshSnapshots();
      const outcome = failures.length === 0 ? 'success' : 'failure';

      this.#emit(
        traceId,
        operationId,
        moduleId,
        record,
        'dispose',
        'complete',
        outcome,
        failures[0]?.error,
        this.#monotonicNow() - startedAt,
      );
      this.#diagnosticsStore.completeTrace(traceId);

      return report;
    });
  }

  /**
   * Best-effort disposal in reverse activation order; one failure does not skip unrelated modules.
   */
  async disposeAll(): Promise<readonly InstanceDisposalReport[]> {
    const moduleIds = [...this.#instances.keys()].reverse();
    const reports: InstanceDisposalReport[] = [];

    for (const moduleId of moduleIds) {
      try {
        reports.push(await this.dispose(moduleId));
      } catch (cause) {
        const record = this.#instances.get(moduleId);
        const error =
          cause instanceof FMRRuntimeError
            ? cause.toRuntimeError()
            : runtimeError(
                'DISPOSAL_FAILED',
                'runtime',
                `runtime could not dispose '${moduleId}'`,
                moduleId,
                cause,
              ).toRuntimeError();

        reports.push(
          Object.freeze({
            mountReleased:
              record === undefined ||
              (record.mountedHandle === undefined && record.preparedMount === undefined),
            moduleDisposed: record?.moduleDisposed ?? false,
            resources: record?.resourceReport ?? EMPTY_RESOURCE_REPORT,
            failures: Object.freeze([Object.freeze({ phase: 'module-dispose', error })]),
          }),
        );
      }
    }

    return Object.freeze(reports);
  }

  snapshot(): RuntimeSnapshot {
    return this.#diagnosticsStore.snapshot();
  }

  inspect(moduleId: ModuleId): readonly ModuleInstanceSnapshot[] {
    return this.#diagnosticsStore.inspect(moduleId);
  }

  getTrace(traceId: string): RuntimeTrace | undefined {
    return this.#diagnosticsStore.getTrace(traceId);
  }

  async #activateResolved(resolved: ResolvedModule, target?: MountTarget): Promise<void> {
    const moduleId = resolved.manifest.id;

    await this.#withModuleLock(moduleId, async () => {
      if (this.#disposeRequested.has(moduleId)) {
        throw runtimeError(
          'OPERATION_CANCELLED',
          'runtime',
          `activation of '${moduleId}' was cancelled by disposal`,
          moduleId,
        );
      }

      const active = this.#instances.get(moduleId);

      if (active) {
        if (
          active.manifest.artifact.id === resolved.manifest.artifact.id &&
          sameVersion(active.manifest.version, resolved.manifest.version)
        ) {
          if (active.state !== 'ready' && active.state !== 'mounted') {
            throw runtimeError(
              'INVALID_TRANSITION',
              'runtime',
              `module '${moduleId}' is not activatable from state '${active.state}'`,
              moduleId,
            );
          }

          const expectedProviders = [
            ...new Set(
              resolved.dependencies
                .map((dependency) =>
                  dependency.kind === 'module'
                    ? dependency.moduleId
                    : dependency.provider.kind === 'module'
                      ? dependency.provider.moduleId
                      : undefined,
                )
                .filter((providerId): providerId is ModuleId => providerId !== undefined),
            ),
          ].sort();

          if (expectedProviders.join('\u0000') !== active.providerIds.join('\u0000')) {
            throw runtimeError(
              'DEPENDENCY_CONFLICT',
              'runtime',
              `active module '${moduleId}' is pinned to a different dependency provider set`,
              moduleId,
            );
          }

          if (target && active.state === 'ready') {
            await this.#mountRecord(active, target);
          } else if (target && active.mountTarget?.id !== target.id) {
            throw runtimeError(
              'INVALID_TRANSITION',
              'runtime',
              `module '${moduleId}' is already mounted to ` +
                `'${active.mountTarget?.id ?? 'another target'}'`,
              moduleId,
            );
          }

          return;
        }

        throw runtimeError(
          'REPLACEMENT_FAILED',
          'runtime',
          `module '${moduleId}' is already active with another artifact; ` +
            'use the replacement protocol',
          moduleId,
        );
      }

      const traceId = this.#newId();
      const operationId = this.#newId();
      const startedAt = this.#monotonicNow();
      const generation = (this.#generations.get(moduleId) ?? 0) + 1;

      this.#generations.set(moduleId, generation);
      const controller = new AbortController();

      this.#controllers.set(moduleId, controller);
      this.#diagnosticsStore.beginTrace(traceId);
      this.#emit(
        traceId,
        operationId,
        moduleId,
        undefined,
        'activate',
        'start',
        'success',
        undefined,
        0,
        resolved.manifest.artifact.id,
        generation,
      );

      let record: RuntimeInstanceRecord | undefined;
      let integrationsProviderIds: readonly ModuleId[] = Object.freeze([]);

      try {
        const integrations = this.#resolveCapabilities(resolved);

        integrationsProviderIds = integrations.providerIds;
        this.#acquireProviderPins(moduleId, integrationsProviderIds);
        const loadStartedAt = this.#monotonicNow();
        const loaded = await loadModule(
          integrations.loader,
          {
            manifest: resolved.manifest,
            operationId,
            generation,
          },
          controller.signal,
        );

        this.#emit(
          traceId,
          operationId,
          moduleId,
          undefined,
          'activate',
          'load',
          'success',
          undefined,
          this.#monotonicNow() - loadStartedAt,
          resolved.manifest.artifact.id,
          generation,
        );

        if (controller.signal.aborted) {
          throw runtimeError(
            'OPERATION_CANCELLED',
            'runtime',
            `activation of '${moduleId}' was cancelled after loading`,
            moduleId,
            controller.signal.reason,
            'load',
          );
        }

        const instanceId = this.#newId();
        const resources = new ModuleResourceScope();
        const published = new Map<CapabilityId, CapabilityBinding>();
        let initializing = false;
        const capabilityAccess: CapabilityAccess = Object.freeze({
          get: (id: CapabilityId) => integrations.capabilities.get(id),
        });
        const context: RuntimeContext = Object.freeze({
          moduleId,
          artifact: resolved.manifest.artifact,
          instanceId,
          generation,
          signal: controller.signal,
          resources,
          capabilities: capabilityAccess,
          publishCapability: (binding: CapabilityBinding) => {
            if (!initializing) {
              throw runtimeError(
                'INVALID_CAPABILITY_PUBLICATION',
                'module',
                'capabilities may only be published during initialize()',
                moduleId,
              );
            }

            if (!isObject(binding) || typeof binding.id !== 'string') {
              throw runtimeError(
                'INVALID_CAPABILITY_PUBLICATION',
                'module',
                'published capability binding is invalid',
                moduleId,
              );
            }

            try {
              validateSemanticVersion(
                binding.version,
                `published capability '${binding.id}'.version`,
              );
            } catch (cause) {
              throw runtimeError(
                'INVALID_CAPABILITY_PUBLICATION',
                'module',
                `module '${moduleId}' published an invalid capability version`,
                moduleId,
                cause,
              );
            }

            const declaration = resolved.manifest.provides?.find((item) => item.id === binding.id);

            if (!declaration || !sameVersion(declaration.version, binding.version)) {
              throw runtimeError(
                'INVALID_CAPABILITY_PUBLICATION',
                'module',
                `module '${moduleId}' published undeclared or incompatible capability ` +
                  `'${binding.id}'`,
                moduleId,
              );
            }

            if (published.has(binding.id)) {
              throw runtimeError(
                'INVALID_CAPABILITY_PUBLICATION',
                'module',
                `module '${moduleId}' published capability '${binding.id}' more than once`,
                moduleId,
              );
            }

            published.set(
              binding.id,
              Object.freeze({
                id: binding.id,
                version: freezeVersion(binding.version),
                value: binding.value,
              }),
            );
          },
        });

        const adapter = integrations.adapter;
        const instantiateStartedAt = this.#monotonicNow();
        const instance = await instantiateModule(adapter, loaded, context);

        this.#emit(
          traceId,
          operationId,
          moduleId,
          undefined,
          'activate',
          'instantiate',
          'success',
          undefined,
          this.#monotonicNow() - instantiateStartedAt,
          resolved.manifest.artifact.id,
          generation,
        );
        record = {
          manifest: resolved.manifest,
          instanceId,
          generation,
          controller,
          resources,
          context,
          instance,
          adapter,
          capabilities: published,
          providerIds: integrations.providerIds,
          state: 'created',
          moduleDisposeAttempted: false,
          moduleDisposed: false,
        };
        this.#instances.set(moduleId, record);
        this.#setState(record, 'initializing');
        initializing = true;

        try {
          if (controller.signal.aborted) {
            throw runtimeError(
              'OPERATION_CANCELLED',
              'runtime',
              `activation of '${moduleId}' was cancelled after instantiation`,
              moduleId,
              controller.signal.reason,
              'instantiate',
            );
          }

          const initializeStartedAt = this.#monotonicNow();

          await instance.initialize(context);
          this.#emit(
            traceId,
            operationId,
            moduleId,
            record,
            'activate',
            'initialize',
            'success',
            undefined,
            this.#monotonicNow() - initializeStartedAt,
          );
        } finally {
          initializing = false;
        }

        if (controller.signal.aborted) {
          throw runtimeError(
            'OPERATION_CANCELLED',
            'runtime',
            `initialization of '${moduleId}' completed after cancellation`,
            moduleId,
            controller.signal.reason,
            'initialize',
          );
        }

        this.#setState(record, 'ready');

        if (target) {
          const mountStartedAt = this.#monotonicNow();

          await this.#mountRecord(record, target);
          this.#emit(
            traceId,
            operationId,
            moduleId,
            record,
            'activate',
            'mount',
            'success',
            undefined,
            this.#monotonicNow() - mountStartedAt,
          );
        }

        this.#refreshSnapshots();
        this.#diagnosticsStore.decide({
          traceId,
          operationId,
          subject: `module:${moduleId}`,
          outcome: 'selected',
          reason: 'resolved plan activation completed',
          moduleId,
          artifactId: resolved.manifest.artifact.id,
        });
        this.#emit(
          traceId,
          operationId,
          moduleId,
          record,
          'activate',
          'complete',
          'success',
          undefined,
          this.#monotonicNow() - startedAt,
        );
      } catch (cause) {
        const error =
          cause instanceof FMRRuntimeError
            ? cause
            : runtimeError(
                'INITIALIZATION_FAILED',
                'module',
                `activation failed for '${moduleId}'`,
                moduleId,
                cause,
                'initialize',
              );
        let cleanupComplete = true;

        if (record) {
          if (record.state !== 'failed') {
            this.#failRecord(record);
          }

          cleanupComplete = await this.#cleanupFailedActivation(record, traceId, operationId);

          if (cleanupComplete && this.#instances.get(moduleId) === record) {
            this.#instances.delete(moduleId);
          }
        }

        if (cleanupComplete) {
          this.#releaseProviderPins(moduleId, integrationsProviderIds);

          if (this.#controllers.get(moduleId) === controller) {
            this.#controllers.delete(moduleId);
          }
        }

        this.#emit(
          traceId,
          operationId,
          moduleId,
          record,
          'activate',
          error.phase ?? 'complete',
          error.code === 'OPERATION_CANCELLED' ? 'cancelled' : 'failure',
          error.toRuntimeError(),
          this.#monotonicNow() - startedAt,
          resolved.manifest.artifact.id,
          generation,
        );
        throw error;
      } finally {
        this.#diagnosticsStore.completeTrace(traceId);
        this.#refreshSnapshots();
      }
    });
  }

  #resolveCapabilities(resolved: ResolvedModule): {
    readonly loader: ReturnType<ModuleLoaderRegistry['require']>;
    readonly adapter: ModuleAdapter;
    readonly capabilities: Map<CapabilityId, CapabilityBinding>;
    readonly providerIds: readonly ModuleId[];
  } {
    const loader = this.#loaders.require(resolved.manifest.loader.id, resolved.manifest.id);
    const adapter = this.#adapters.require(resolved.manifest.adapter.id, resolved.manifest.id);
    const capabilities = new Map<CapabilityId, CapabilityBinding>();
    const providerIds = new Set<ModuleId>();

    for (const dependency of resolved.dependencies) {
      const providerId =
        dependency.kind === 'module'
          ? dependency.moduleId
          : dependency.provider.kind === 'module'
            ? dependency.provider.moduleId
            : undefined;
      const providerRecord = providerId === undefined ? undefined : this.#instances.get(providerId);

      if (providerId !== undefined) {
        if (
          !providerRecord ||
          this.#disposeRequested.has(providerId) ||
          (providerRecord.state !== 'ready' && providerRecord.state !== 'mounted')
        ) {
          throw runtimeError(
            'DEPENDENCY_CONFLICT',
            'runtime',
            `dependency provider '${providerId}' is not active`,
            resolved.manifest.id,
          );
        }

        providerIds.add(providerId);
      }

      if (dependency.kind !== 'capability') {
        continue;
      }

      const binding =
        dependency.provider.kind === 'host'
          ? this.#hostCapabilities.get(dependency.capabilityId)
          : providerRecord?.capabilities.get(dependency.capabilityId);

      if (!binding) {
        throw runtimeError(
          'CAPABILITY_UNAVAILABLE',
          'runtime',
          `resolved capability '${dependency.capabilityId}' is not published by ` +
            'its selected provider',
          resolved.manifest.id,
        );
      }

      const requirement = resolved.manifest.requires?.find(
        (item) => item.id === dependency.capabilityId,
      );

      if (!requirement || !satisfiesVersionRange(binding.version, requirement.version)) {
        throw runtimeError(
          'CAPABILITY_UNAVAILABLE',
          'runtime',
          `capability '${dependency.capabilityId}' does not satisfy the manifest requirement`,
          resolved.manifest.id,
        );
      }

      capabilities.set(dependency.capabilityId, binding);
    }

    return { loader, adapter, capabilities, providerIds: Object.freeze([...providerIds].sort()) };
  }

  #acquireProviderPins(moduleId: ModuleId, providerIds: readonly ModuleId[]): void {
    for (const providerId of providerIds) {
      const dependents = this.#dependents.get(providerId) ?? new Set<ModuleId>();

      dependents.add(moduleId);
      this.#dependents.set(providerId, dependents);
    }
  }

  #releaseProviderPins(moduleId: ModuleId, providerIds: readonly ModuleId[]): void {
    for (const providerId of providerIds) {
      const dependents = this.#dependents.get(providerId);

      if (!dependents) {
        continue;
      }

      dependents.delete(moduleId);

      if (dependents.size === 0) {
        this.#dependents.delete(providerId);
      }
    }
  }

  #registerHostCapability(binding: CapabilityBinding): void {
    if (!isObject(binding) || typeof binding.id !== 'string' || !isObject(binding.version)) {
      throw new TypeError('host capability binding must contain an id and semantic version');
    }

    if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(binding.id) || binding.id.length > 160) {
      throw new TypeError('host capability id is invalid');
    }

    validateSemanticVersion(binding.version, `hostCapabilities['${binding.id}'].version`);

    if (this.#hostCapabilities.has(binding.id)) {
      throw new TypeError(`duplicate host capability '${binding.id}'`);
    }

    this.#hostCapabilities.set(
      binding.id,
      Object.freeze({
        id: binding.id,
        version: freezeVersion(binding.version),
        value: binding.value,
      }),
    );
  }

  async #mountRecord(record: RuntimeInstanceRecord, target: MountTarget): Promise<void> {
    if (record.state === 'mounted' && record.mountTarget?.id === target.id) {
      return;
    }

    if (record.state !== 'ready') {
      throw runtimeError(
        'INVALID_TRANSITION',
        'runtime',
        `cannot mount '${record.manifest.id}' from state '${record.state}'`,
        record.manifest.id,
      );
    }

    if (!isMountableAdapter(record.adapter)) {
      throw runtimeError(
        'MOUNT_UNSUPPORTED',
        'adapter',
        `adapter '${record.adapter.id}' does not support mounting`,
        record.manifest.id,
      );
    }

    const adapter = record.adapter;

    if (typeof target.id !== 'string' || target.id.length === 0) {
      throw runtimeError(
        'MOUNT_FAILED',
        'host',
        'mount target id must be a non-empty string',
        record.manifest.id,
      );
    }

    if (record.controller.signal.aborted) {
      throw runtimeError(
        'OPERATION_CANCELLED',
        'runtime',
        `mount of '${record.manifest.id}' was cancelled before preparation`,
        record.manifest.id,
      );
    }

    let prepared: PreparedMount | undefined;

    this.#setState(record, 'preparing');

    try {
      prepared = await adapter.prepareMount(record.instance, target, record.context);

      if (!isOpaqueToken(prepared)) {
        throw new TypeError('adapter prepareMount() returned an invalid token');
      }

      record.preparedMount = prepared;

      if (record.controller.signal.aborted) {
        throw runtimeError(
          'OPERATION_CANCELLED',
          'runtime',
          'mount was cancelled after preparation',
          record.manifest.id,
        );
      }

      this.#setState(record, 'prepared');
      this.#setState(record, 'mounting');
      const result: MountCommitResult = await adapter.commitMount(
        prepared,
        undefined,
        record.context,
      );

      if (!isObject(result) || !isOpaqueToken(result.active) || result.retired !== undefined) {
        throw new TypeError('adapter commitMount() returned an invalid initial mount result');
      }

      record.mountedHandle = result.active;
      record.mountTarget = target;
      delete record.preparedMount;
      prepared = undefined;

      if (record.controller.signal.aborted) {
        throw runtimeError(
          'OPERATION_CANCELLED',
          'runtime',
          'mount commit completed after cancellation',
          record.manifest.id,
        );
      }

      this.#setState(record, 'mounted');
    } catch (cause) {
      this.#failPartialMount(record);

      if (record.preparedMount !== undefined) {
        try {
          await adapter.abortMount(
            record.preparedMount,
            createCleanupRuntimeContext(record.context),
          );
          delete record.preparedMount;
        } catch (abortCause) {
          throw runtimeError(
            'MOUNT_FAILED',
            'adapter',
            `mount failed and adapter abortMount() also failed for '${record.manifest.id}'`,
            record.manifest.id,
            new AggregateError([cause, abortCause]),
            'mount-abort',
          );
        }
      }

      if (cause instanceof FMRRuntimeError) {
        throw cause;
      }

      throw runtimeError(
        'MOUNT_FAILED',
        'adapter',
        `adapter '${record.adapter.id}' failed to mount '${record.manifest.id}'`,
        record.manifest.id,
        cause,
        'mount',
      );
    }
  }

  async #cleanupFailedActivation(
    record: RuntimeInstanceRecord,
    traceId: string,
    operationId: string,
  ): Promise<boolean> {
    const cleanupRuntimeContext = createCleanupRuntimeContext(record.context);

    if (record.preparedMount !== undefined) {
      try {
        if (!isMountableAdapter(record.adapter)) {
          throw new TypeError(`adapter '${record.adapter.id}' lost its mount capability`);
        }

        await record.adapter.abortMount(record.preparedMount, cleanupRuntimeContext);
        delete record.preparedMount;
      } catch (cause) {
        this.#emit(
          traceId,
          operationId,
          record.manifest.id,
          record,
          'activate-cleanup',
          'mount-abort',
          'failure',
          runtimeError(
            'DISPOSAL_FAILED',
            'adapter',
            `adapter '${record.adapter.id}' could not abort a prepared mount`,
            record.manifest.id,
            cause,
            'mount-abort',
          ).toRuntimeError(),
        );

        return false;
      }
    }

    if (record.mountedHandle !== undefined) {
      try {
        if (!isMountableAdapter(record.adapter)) {
          throw new TypeError(`adapter '${record.adapter.id}' lost its mount capability`);
        }

        await record.adapter.releaseMount(record.mountedHandle, cleanupRuntimeContext);
        delete record.mountedHandle;
        delete record.mountTarget;
      } catch (cause) {
        this.#emit(
          traceId,
          operationId,
          record.manifest.id,
          record,
          'activate-cleanup',
          'mount-release',
          'failure',
          runtimeError(
            'DISPOSAL_FAILED',
            'adapter',
            `adapter '${record.adapter.id}' could not release a partially committed mount`,
            record.manifest.id,
            cause,
            'mount-release',
          ).toRuntimeError(),
        );

        return false;
      }
    }

    if (!record.moduleDisposeAttempted) {
      record.moduleDisposeAttempted = true;

      try {
        await record.instance.dispose(cleanupRuntimeContext);
        record.moduleDisposed = true;
      } catch (cause) {
        record.moduleDisposeFailure = Object.freeze({
          phase: 'module-dispose',
          error: runtimeError(
            'DISPOSAL_FAILED',
            'module',
            `module '${record.manifest.id}' cleanup dispose() failed`,
            record.manifest.id,
            cause,
            'module-dispose',
          ).toRuntimeError(),
        });
        this.#emit(
          traceId,
          operationId,
          record.manifest.id,
          record,
          'activate-cleanup',
          'module-dispose',
          'failure',
          record.moduleDisposeFailure.error,
        );
      }
    }

    if (record.resourceReport === undefined) {
      const cleanupContext: ResourceCleanupContext = Object.freeze({
        moduleId: record.manifest.id,
        instanceId: record.instanceId,
        generation: record.generation,
        signal: cleanupRuntimeContext.signal,
      });

      record.resourceReport = await record.resources.dispose(cleanupContext);
    }

    for (const failure of record.resourceReport.failures) {
      this.#emit(
        traceId,
        operationId,
        record.manifest.id,
        record,
        'activate-cleanup',
        'resource-dispose',
        'failure',
        failure.error,
      );
    }

    const cleanupSucceeded =
      record.moduleDisposed &&
      !record.moduleDisposeFailure &&
      record.resourceReport.failures.length === 0;

    if (!cleanupSucceeded) {
      return false;
    }

    if (record.state === 'failed') {
      this.#setState(record, 'disposing');
    }

    if (record.state === 'disposing') {
      this.#setState(record, 'disposed');
    }

    return true;
  }

  #requireInstance(moduleId: ModuleId): RuntimeInstanceRecord {
    const record = this.#instances.get(moduleId);

    if (!record) {
      throw runtimeError(
        'MODULE_NOT_FOUND',
        'runtime',
        `module '${moduleId}' is not active`,
        moduleId,
      );
    }

    return record;
  }

  #setState(record: RuntimeInstanceRecord, next: ModuleLifecycleState): void {
    if (!TRANSITIONS[record.state].includes(next)) {
      throw runtimeError(
        'INVALID_TRANSITION',
        'runtime',
        `invalid lifecycle transition '${record.state}' -> '${next}' for '${record.manifest.id}'`,
        record.manifest.id,
      );
    }

    record.state = next;
    this.#refreshSnapshots();
  }

  #failPartialMount(record: RuntimeInstanceRecord): void {
    const state = record.state;

    if (state === 'preparing' || state === 'prepared' || state === 'mounting') {
      this.#failRecord(record);
    }
  }

  #failRecord(record: RuntimeInstanceRecord): void {
    if (record.state !== 'failed' && record.state !== 'disposing' && record.state !== 'disposed') {
      this.#setState(record, 'failed');
    }
  }

  #snapshotRecord(record: RuntimeInstanceRecord): ModuleInstanceSnapshot {
    return Object.freeze({
      moduleId: record.manifest.id,
      artifactId: record.manifest.artifact.id,
      instanceId: record.instanceId,
      generation: record.generation,
      state: record.state,
      ...(record.mountTarget === undefined ? {} : { mountTargetId: record.mountTarget.id }),
    });
  }

  #snapshotInstances(): readonly ModuleInstanceSnapshot[] {
    return Object.freeze(
      [...this.#instances.values()].map((record) => this.#snapshotRecord(record)),
    );
  }

  #refreshSnapshots(): void {
    this.#diagnosticsStore.setInstances(this.#snapshotInstances());
  }

  #emit(
    traceId: string,
    operationId: string,
    moduleId: ModuleId,
    record: RuntimeInstanceRecord | undefined,
    operation: string,
    phase: string,
    outcome: 'success' | 'failure' | 'cancelled',
    error?: RuntimeError,
    durationMs?: number,
    artifactId?: string,
    generation?: Generation,
  ): RuntimeEvent {
    return this.#diagnosticsStore.emit({
      traceId,
      spanId: operationId,
      operationId,
      moduleId,
      ...(record === undefined
        ? {}
        : { artifactId: record.manifest.artifact.id, generation: record.generation }),
      ...(artifactId === undefined ? {} : { artifactId }),
      ...(generation === undefined ? {} : { generation }),
      operation,
      phase,
      outcome,
      ...(error === undefined ? {} : { error }),
      ...(durationMs === undefined ? {} : { durationMs }),
    });
  }

  #newId(): string {
    const id = this.#idFactory();

    if (typeof id !== 'string' || id.length === 0 || id.length > 256) {
      throw new TypeError('idFactory must return a non-empty string of at most 256 characters');
    }

    return id;
  }

  async #withModuleLock<T>(moduleId: ModuleId, operation: () => Promise<T>): Promise<T> {
    let entry = this.#mutexes.get(moduleId);

    if (!entry) {
      entry = { mutex: new Mutex(), references: 0 };
      this.#mutexes.set(moduleId, entry);
    }

    entry.references += 1;

    try {
      return await entry.mutex.runExclusive(operation);
    } finally {
      entry.references -= 1;

      if (
        entry.references === 0 &&
        !entry.mutex.isLocked() &&
        this.#mutexes.get(moduleId) === entry
      ) {
        this.#mutexes.delete(moduleId);
      }
    }
  }
}
