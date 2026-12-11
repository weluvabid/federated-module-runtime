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
  ModuleInstanceSnapshot,
  ModuleLifecycleState,
  ModuleUpdate,
  MountCommitResult,
  MountTarget,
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
import { validateSemanticVersion, versionToString } from './semver.js';
import { RuntimeDiagnosticsStore } from './diagnostics.js';
import { RuntimeCapabilityManager } from './runtime-capabilities.js';
import { RuntimeRecordLifecycle, type RuntimeInstanceRecord } from './runtime-record-lifecycle.js';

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

export interface ReplacementOptions {
  /** Override the previous mount target. Defaults to the currently mounted target. */
  readonly mountTarget?: MountTarget;
}

interface MutexEntry {
  readonly mutex: Mutex;
  references: number;
}

type MountableAdapter = Extract<ModuleAdapter, { readonly capabilities: { readonly mount: true } }>;

function isMountableAdapter(adapter: ModuleAdapter): adapter is MountableAdapter {
  return adapter.capabilities.mount;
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
  retryable = false,
): FMRRuntimeError {
  return new FMRRuntimeError({
    code,
    origin,
    message,
    ...(moduleId === undefined ? {} : { moduleId }),
    ...(cause === undefined ? {} : { cause }),
    ...(phase === undefined ? {} : { phase }),
    retryable,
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
  readonly #capabilityManager: RuntimeCapabilityManager;
  readonly #recordLifecycle: RuntimeRecordLifecycle;
  readonly #instances = new Map<ModuleId, RuntimeInstanceRecord>();
  readonly #retiredInstances = new Map<ModuleId, RuntimeInstanceRecord[]>();
  readonly #generations = new Map<ModuleId, number>();
  readonly #controllers = new Map<ModuleId, AbortController>();
  readonly #replacementControllers = new Map<ModuleId, AbortController>();
  readonly #disposeRequested = new Set<ModuleId>();
  readonly #mutexes = new Map<ModuleId, MutexEntry>();
  readonly #idFactory: () => string;
  readonly #now: () => number;
  readonly #monotonicNow: () => number;
  readonly #diagnosticsStore: RuntimeDiagnosticsStore;
  #shutdownState: 'open' | 'closing' | 'closed' = 'open';
  #shutdownPromise: Promise<readonly InstanceDisposalReport[]> | undefined;
  #activeOperations = 0;
  #quiescenceResolver: (() => void) | undefined;

  constructor(options: FMRRuntimeOptions) {
    if (
      typeof options.runtimeId !== 'string' ||
      options.runtimeId.length === 0 ||
      options.runtimeId.length > 128
    ) {
      throw new TypeError('runtimeId must be a non-empty string of at most 128 characters');
    }

    this.runtimeId = options.runtimeId;
    this.#capabilityManager = new RuntimeCapabilityManager({
      loaders: options.loaders,
      adapters: options.adapters,
      getInstance: (moduleId) => this.#instances.get(moduleId),
      isDisposeRequested: (moduleId) => this.#disposeRequested.has(moduleId),
      createError: (code, message, moduleId) => runtimeError(code, 'runtime', message, moduleId),
    });
    this.#idFactory = options.idFactory ?? (() => globalThis.crypto.randomUUID());
    this.#now = options.now ?? Date.now;
    this.#monotonicNow = options.monotonicNow ?? (() => globalThis.performance.now());

    const maxEvents = options.maxEvents ?? 1_000;
    const maxTraces = options.maxTraces ?? 100;

    validatePositiveInteger(maxEvents, 'maxEvents');
    validatePositiveInteger(maxTraces, 'maxTraces');

    for (const binding of options.hostCapabilities ?? []) {
      this.#capabilityManager.registerHostCapability(binding);
    }

    this.#diagnosticsStore = new RuntimeDiagnosticsStore({
      runtimeId: this.runtimeId,
      maxEvents,
      maxTraces,
      now: this.#now,
    });
    this.diagnostics = this.#diagnosticsStore;
    this.#recordLifecycle = new RuntimeRecordLifecycle({
      setState: (record, next) => this.#setState(record, next),
      failPartialMount: (record) => this.#failPartialMount(record),
      emit: (...args) => this.#emit(...args),
    });
  }

  /**
   * Activates a resolved plan in dependency-first order. Earlier successful modules remain
   * active if a later activation fails.
   */
  async activate(
    plan: ResolvedPlan,
    options: ActivationOptions = {},
  ): Promise<readonly ModuleInstanceSnapshot[]> {
    const leave = this.#enterOperation();

    try {
      return await this.#activatePlan(plan, options);
    } finally {
      leave();
    }
  }

  async #activatePlan(
    plan: ResolvedPlan,
    options: ActivationOptions,
  ): Promise<readonly ModuleInstanceSnapshot[]> {
    if (!isObject(plan) || !Array.isArray(plan.modules) || !Array.isArray(plan.decisions)) {
      throw runtimeError('DEPENDENCY_CONFLICT', 'runtime', 'resolved plan is invalid');
    }

    this.#recordPlanDecisions(plan);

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

  /**
   * Replaces active generations in dependency-first plan order. A mounted generation is replaced
   * only through an adapter that guarantees an atomic mount handoff.
   */
  async replace(
    plan: ResolvedPlan,
    options: ReadonlyMap<ModuleId, ReplacementOptions> = new Map(),
  ): Promise<readonly ModuleInstanceSnapshot[]> {
    const leave = this.#enterOperation();

    try {
      return await this.#replacePlan(plan, options);
    } finally {
      leave();
    }
  }

  async #replacePlan(
    plan: ResolvedPlan,
    options: ReadonlyMap<ModuleId, ReplacementOptions>,
  ): Promise<readonly ModuleInstanceSnapshot[]> {
    if (!isObject(plan) || !Array.isArray(plan.modules) || !Array.isArray(plan.decisions)) {
      throw runtimeError('DEPENDENCY_CONFLICT', 'runtime', 'resolved replacement plan is invalid');
    }

    this.#recordPlanDecisions(plan);

    for (const resolved of plan.modules) {
      await this.#replaceResolved(resolved, options.get(resolved.manifest.id));
    }

    return this.#snapshotInstances();
  }

  /**
   * Retries retry-safe adapter cleanup for generations retired by a successful replacement.
   * Module disposal and resource callbacks remain one-shot; failures are retained and reported.
   * A failed adapter release never rolls back the already-published new generation.
   */
  async retryRetired(moduleId: ModuleId): Promise<readonly InstanceDisposalReport[]> {
    const leave = this.#enterOperation(true);

    try {
      return await this.#retryRetired(moduleId);
    } finally {
      leave();
    }
  }

  async #retryRetired(moduleId: ModuleId): Promise<readonly InstanceDisposalReport[]> {
    return this.#withModuleLock(moduleId, async () => {
      const retired = this.#retiredInstances.get(moduleId) ?? [];

      if (retired.length === 0) {
        return Object.freeze([]);
      }

      const traceId = this.#newId();
      const operationId = this.#newId();

      this.#diagnosticsStore.beginTrace(traceId);
      const remaining: RuntimeInstanceRecord[] = [];
      const reports: InstanceDisposalReport[] = [];

      for (const record of retired) {
        if (record.state !== 'failed') {
          this.#failRecord(record);
        }

        const complete = await this.#recordLifecycle.cleanupFailedActivation(
          record,
          traceId,
          operationId,
        );

        if (complete && record.pinOwnerId) {
          this.#capabilityManager.releaseProviderPins(record.pinOwnerId, record.providerIds);
          delete record.pinOwnerId;
        }

        const failures: InstanceDisposalFailure[] = [];

        if (record.mountReleaseFailure) {
          failures.push(record.mountReleaseFailure);
        }

        if (record.moduleDisposeFailure) {
          failures.push(record.moduleDisposeFailure);
        }

        for (const failure of record.resourceReport?.failures ?? []) {
          failures.push(Object.freeze({ phase: 'module-dispose', error: failure.error }));
        }

        reports.push(
          Object.freeze({
            mountReleased: record.mountedHandle === undefined && record.preparedMount === undefined,
            moduleDisposed: record.moduleDisposed,
            resources: record.resourceReport ?? EMPTY_RESOURCE_REPORT,
            failures: Object.freeze(failures),
          }),
        );

        if (!complete) {
          remaining.push(record);
        }
      }

      if (remaining.length > 0) {
        this.#retiredInstances.set(moduleId, remaining);
      } else {
        this.#retiredInstances.delete(moduleId);
      }

      this.#diagnosticsStore.completeTrace(traceId);
      this.#refreshSnapshots();

      return Object.freeze(reports);
    });
  }

  /** Mounts an initialized instance through its selected adapter. */
  async mount(moduleId: ModuleId, target: MountTarget): Promise<ModuleInstanceSnapshot> {
    const leave = this.#enterOperation();

    try {
      return await this.#mount(moduleId, target);
    } finally {
      leave();
    }
  }

  async #mount(moduleId: ModuleId, target: MountTarget): Promise<ModuleInstanceSnapshot> {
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
        await this.#recordLifecycle.mountRecord(record, target);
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
    const leave = this.#enterOperation();

    try {
      return await this.#update(moduleId, update);
    } finally {
      leave();
    }
  }

  async #update(moduleId: ModuleId, update: ModuleUpdate): Promise<ModuleInstanceSnapshot> {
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
    const leave = this.#enterOperation(true);

    try {
      return await this.#dispose(moduleId);
    } finally {
      leave();
    }
  }

  async #dispose(moduleId: ModuleId): Promise<InstanceDisposalReport> {
    const dependents = this.#capabilityManager.getDependents(moduleId);

    if (dependents.length > 0) {
      throw runtimeError(
        'INVALID_TRANSITION',
        'runtime',
        `cannot dispose '${moduleId}' while active dependents remain: ${dependents.join(', ')}`,
        moduleId,
        undefined,
        'dependency-ownership',
      );
    }

    this.#disposeRequested.add(moduleId);
    this.#controllers.get(moduleId)?.abort('module disposal requested');
    this.#replacementControllers.get(moduleId)?.abort('module disposal requested');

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
                true,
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
                true,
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
        this.#capabilityManager.releaseProviderPins(moduleId, record.providerIds);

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
    const leave = this.#enterOperation(true);

    try {
      return await this.#disposeAll();
    } finally {
      leave();
    }
  }

  async #disposeAll(): Promise<readonly InstanceDisposalReport[]> {
    const moduleIds = [
      ...new Set([...this.#instances.keys(), ...this.#retiredInstances.keys()]),
    ].reverse();
    const reports: InstanceDisposalReport[] = [];

    for (const moduleId of moduleIds) {
      try {
        reports.push(await this.#dispose(moduleId));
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

      reports.push(...(await this.#retryRetired(moduleId)));
    }

    return Object.freeze(reports);
  }

  /**
   * Permanently closes this runtime, aborts admitted work, waits for it to settle, then disposes
   * active and retired generations. Concurrent callers share the same shutdown promise/report.
   * Do not await shutdown from a module lifecycle hook; that hook is part of the quiescence barrier.
   */
  shutdown(): Promise<readonly InstanceDisposalReport[]> {
    if (this.#shutdownPromise !== undefined) {
      return this.#shutdownPromise;
    }

    this.#shutdownState = 'closing';

    for (const controller of this.#controllers.values()) {
      controller.abort('runtime shutdown requested');
    }

    for (const controller of this.#replacementControllers.values()) {
      controller.abort('runtime shutdown requested');
    }

    this.#shutdownPromise = this.#finishShutdown();

    return this.#shutdownPromise;
  }

  async #finishShutdown(): Promise<readonly InstanceDisposalReport[]> {
    await this.#waitForQuiescence();
    const reports = await this.#disposeAll();

    this.#shutdownState = 'closed';
    this.#refreshSnapshots();

    return reports;
  }

  #enterOperation(allowAfterShutdown = false): () => void {
    if (
      this.#shutdownState !== 'open' &&
      !(allowAfterShutdown && this.#shutdownState === 'closed')
    ) {
      throw runtimeError(
        'RUNTIME_SHUTTING_DOWN',
        'runtime',
        `runtime '${this.runtimeId}' is ${this.#shutdownState} and does not accept new operations`,
      );
    }

    this.#activeOperations += 1;
    let left = false;

    return () => {
      if (left) {
        return;
      }

      left = true;
      this.#activeOperations -= 1;

      if (this.#activeOperations === 0) {
        this.#quiescenceResolver?.();
        this.#quiescenceResolver = undefined;
      }
    };
  }

  #waitForQuiescence(): Promise<void> {
    if (this.#activeOperations === 0) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      this.#quiescenceResolver = resolve;
    });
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
      if (this.#shutdownState !== 'open') {
        throw runtimeError(
          'OPERATION_CANCELLED',
          'runtime',
          `activation of '${moduleId}' was cancelled by runtime shutdown`,
          moduleId,
        );
      }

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
            await this.#recordLifecycle.mountRecord(active, target);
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
        const integrations = this.#capabilityManager.resolve(resolved);

        integrationsProviderIds = integrations.providerIds;
        this.#capabilityManager.acquireProviderPins(moduleId, integrationsProviderIds);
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

          await this.#recordLifecycle.mountRecord(record, target);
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

          cleanupComplete = await this.#recordLifecycle.cleanupFailedActivation(
            record,
            traceId,
            operationId,
          );

          if (cleanupComplete && this.#instances.get(moduleId) === record) {
            this.#instances.delete(moduleId);
          }
        }

        if (cleanupComplete) {
          this.#capabilityManager.releaseProviderPins(moduleId, integrationsProviderIds);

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

  async #replaceResolved(
    resolved: ResolvedModule,
    options: ReplacementOptions | undefined,
  ): Promise<void> {
    const moduleId = resolved.manifest.id;

    await this.#withModuleLock(moduleId, async () => {
      if (this.#shutdownState !== 'open') {
        throw runtimeError(
          'OPERATION_CANCELLED',
          'runtime',
          `replacement of '${moduleId}' was cancelled by runtime shutdown`,
          moduleId,
        );
      }

      if (this.#disposeRequested.has(moduleId)) {
        throw runtimeError(
          'OPERATION_CANCELLED',
          'runtime',
          `replacement of '${moduleId}' was cancelled by disposal`,
          moduleId,
        );
      }

      const previous = this.#requireInstance(moduleId);

      if (previous.state !== 'ready' && previous.state !== 'mounted') {
        throw runtimeError(
          'INVALID_TRANSITION',
          'runtime',
          `cannot replace '${moduleId}' from state '${previous.state}'`,
          moduleId,
        );
      }

      if (
        previous.manifest.artifact.id === resolved.manifest.artifact.id &&
        sameVersion(previous.manifest.version, resolved.manifest.version)
      ) {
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

        if (expectedProviders.join('\u0000') !== previous.providerIds.join('\u0000')) {
          throw runtimeError(
            'DEPENDENCY_CONFLICT',
            'runtime',
            `active module '${moduleId}' is pinned to a different dependency provider set`,
            moduleId,
          );
        }

        return;
      }

      if ((this.#retiredInstances.get(moduleId)?.length ?? 0) > 0) {
        throw runtimeError(
          'REPLACEMENT_FAILED',
          'runtime',
          `module '${moduleId}' has an uncollected retired generation; retry its cleanup first`,
          moduleId,
          undefined,
          'retirement',
        );
      }

      const dependents = this.#capabilityManager.getDependents(moduleId);

      if (dependents.length > 0) {
        throw runtimeError(
          'REPLACEMENT_FAILED',
          'runtime',
          `cannot replace '${moduleId}' while active dependents retain its generation: ${dependents.join(', ')}`,
          moduleId,
          undefined,
          'dependency-ownership',
        );
      }

      const integrations = this.#capabilityManager.resolve(resolved);
      const target = options?.mountTarget ?? previous.mountTarget;
      const previousHandle = previous.mountedHandle;

      if (previousHandle !== undefined) {
        if (
          !isMountableAdapter(previous.adapter) ||
          !previous.adapter.capabilities.atomicReplacement ||
          integrations.adapter !== previous.adapter ||
          !isMountableAdapter(integrations.adapter) ||
          !integrations.adapter.capabilities.atomicReplacement
        ) {
          throw runtimeError(
            'REPLACEMENT_FAILED',
            'adapter',
            `mounted module '${moduleId}' requires the same adapter with atomic replacement ` +
              'support',
            moduleId,
            undefined,
            'preflight',
          );
        }
      }

      if (previousHandle !== undefined && target === undefined) {
        throw runtimeError(
          'REPLACEMENT_FAILED',
          'runtime',
          `mounted module '${moduleId}' has no retained mount target`,
          moduleId,
          undefined,
          'preflight',
        );
      }

      if (target !== undefined) {
        if (typeof target.id !== 'string' || target.id.length === 0) {
          throw runtimeError(
            'MOUNT_FAILED',
            'host',
            'mount target id must be a non-empty string',
            moduleId,
          );
        }

        if (!isMountableAdapter(integrations.adapter)) {
          throw runtimeError(
            'MOUNT_UNSUPPORTED',
            'adapter',
            `adapter '${integrations.adapter.id}' does not support mounting`,
            moduleId,
          );
        }
      }

      const traceId = this.#newId();
      const operationId = this.#newId();
      const startedAt = this.#monotonicNow();
      const generation = (this.#generations.get(moduleId) ?? previous.generation) + 1;

      this.#generations.set(moduleId, generation);
      const controller = new AbortController();
      const stagingPin = `__fmr_replacement_${this.#newId()}`;
      let record: RuntimeInstanceRecord | undefined;
      let committed = false;
      let phase = 'load';

      this.#replacementControllers.set(moduleId, controller);
      this.#diagnosticsStore.beginTrace(traceId);
      this.#emit(
        traceId,
        operationId,
        moduleId,
        previous,
        'replace',
        'start',
        'success',
        undefined,
        0,
        resolved.manifest.artifact.id,
        generation,
      );
      this.#capabilityManager.acquireProviderPins(stagingPin, integrations.providerIds);

      try {
        const loadStartedAt = this.#monotonicNow();
        const loaded = await loadModule(
          integrations.loader,
          { manifest: resolved.manifest, operationId, generation },
          controller.signal,
        );

        this.#emit(
          traceId,
          operationId,
          moduleId,
          undefined,
          'replace',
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
            `replacement of '${moduleId}' was cancelled after loading`,
            moduleId,
          );
        }

        const instanceId = this.#newId();
        const resources = new ModuleResourceScope();
        const published = new Map<CapabilityId, CapabilityBinding>();
        let initializing = false;
        const context: RuntimeContext = Object.freeze({
          moduleId,
          artifact: resolved.manifest.artifact,
          instanceId,
          generation,
          signal: controller.signal,
          resources,
          capabilities: Object.freeze({
            get: (id: CapabilityId) => integrations.capabilities.get(id),
          }),
          publishCapability: (binding: CapabilityBinding) => {
            if (!initializing || !isObject(binding) || typeof binding.id !== 'string') {
              throw runtimeError(
                'INVALID_CAPABILITY_PUBLICATION',
                'module',
                'capabilities may only be published as valid bindings during initialize()',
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

            if (
              !declaration ||
              !sameVersion(declaration.version, binding.version) ||
              published.has(binding.id)
            ) {
              throw runtimeError(
                'INVALID_CAPABILITY_PUBLICATION',
                'module',
                `module '${moduleId}' published undeclared, incompatible, or ` +
                  `duplicate capability '${binding.id}'`,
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

        phase = 'instantiate';
        const instantiateStartedAt = this.#monotonicNow();
        const instance = await instantiateModule(integrations.adapter, loaded, context);

        this.#emit(
          traceId,
          operationId,
          moduleId,
          undefined,
          'replace',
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
          adapter: integrations.adapter,
          capabilities: published,
          providerIds: integrations.providerIds,
          state: 'created',
          moduleDisposeAttempted: false,
          moduleDisposed: false,
        };
        this.#setState(record, 'initializing');
        phase = 'initialize';
        initializing = true;

        try {
          await instance.initialize(context);
        } finally {
          initializing = false;
        }

        if (controller.signal.aborted) {
          throw runtimeError(
            'OPERATION_CANCELLED',
            'runtime',
            `replacement initialization of '${moduleId}' completed after cancellation`,
            moduleId,
          );
        }

        this.#setState(record, 'ready');
        this.#emit(traceId, operationId, moduleId, record, 'replace', 'initialize', 'success');

        if (typeof instance.prepare === 'function') {
          phase = 'prepare';
          const prepareStartedAt = this.#monotonicNow();

          await instance.prepare(context);

          if (controller.signal.aborted) {
            throw runtimeError(
              'OPERATION_CANCELLED',
              'runtime',
              `replacement preparation of '${moduleId}' completed after cancellation`,
              moduleId,
            );
          }

          this.#emit(
            traceId,
            operationId,
            moduleId,
            record,
            'replace',
            'prepare',
            'success',
            undefined,
            this.#monotonicNow() - prepareStartedAt,
          );
        }

        if (this.#disposeRequested.has(moduleId) || controller.signal.aborted) {
          throw runtimeError(
            'OPERATION_CANCELLED',
            'runtime',
            `replacement of '${moduleId}' was cancelled before commit`,
            moduleId,
          );
        }

        if (target !== undefined) {
          const adapter = integrations.adapter;

          if (!isMountableAdapter(adapter)) {
            throw new TypeError('replacement adapter is not mountable');
          }

          phase = 'mount-prepare';
          const mountStartedAt = this.#monotonicNow();

          this.#setState(record, 'preparing');
          const prepared = await adapter.prepareMount(instance, target, context);

          if (!isOpaqueToken(prepared)) {
            throw new TypeError('adapter prepareMount() returned an invalid token');
          }

          record.preparedMount = prepared;

          if (controller.signal.aborted) {
            throw runtimeError(
              'OPERATION_CANCELLED',
              'runtime',
              `replacement mount of '${moduleId}' was cancelled after preparation`,
              moduleId,
            );
          }

          this.#setState(record, 'prepared');
          this.#setState(record, 'mounting');
          phase = 'mount-commit';
          let result: MountCommitResult;

          if (adapter.capabilities.atomicReplacement) {
            const atomicAdapter = adapter as Extract<
              ModuleAdapter,
              { readonly capabilities: { readonly mount: true; readonly atomicReplacement: true } }
            >;

            result = await atomicAdapter.commitMount(prepared, previousHandle, context);
            committed = true;
          } else {
            if (previousHandle !== undefined) {
              throw runtimeError(
                'REPLACEMENT_FAILED',
                'adapter',
                `adapter '${adapter.id}' does not support atomic replacement`,
                moduleId,
              );
            }

            const nonAtomicAdapter = adapter as Extract<
              ModuleAdapter,
              { readonly capabilities: { readonly mount: true; readonly atomicReplacement: false } }
            >;

            result = await nonAtomicAdapter.commitMount(prepared, undefined, context);
            committed = true;
          }

          if (
            !isObject(result) ||
            !isOpaqueToken(result.active) ||
            (previousHandle === undefined
              ? result.retired !== undefined
              : result.retired !== previousHandle || result.active === previousHandle)
          ) {
            throw new TypeError('adapter commitMount() returned an invalid replacement result');
          }

          record.mountedHandle = result.active;
          record.mountTarget = target;
          delete record.preparedMount;
          this.#setState(record, 'mounted');
          this.#emit(
            traceId,
            operationId,
            moduleId,
            record,
            'replace',
            'mount-commit',
            'success',
            undefined,
            this.#monotonicNow() - mountStartedAt,
          );
        } else {
          committed = true;
        }

        // Publication is the linearization point: before this line the previous generation owns
        // the module ID; after it, all new operations observe the replacement generation.
        previous.controller.abort('module generation replaced');
        this.#instances.set(moduleId, record);
        this.#controllers.set(moduleId, controller);
        this.#generations.set(moduleId, generation);
        this.#capabilityManager.releaseProviderPins(stagingPin, integrations.providerIds);
        this.#capabilityManager.releaseProviderPins(moduleId, previous.providerIds);
        this.#capabilityManager.acquireProviderPins(moduleId, integrations.providerIds);

        // Keep the old generation's providers pinned until its own cleanup has completed.
        const retiredPin = `__fmr_retired_${this.#newId()}`;

        this.#capabilityManager.acquireProviderPins(retiredPin, previous.providerIds);

        // The atomic adapter handoff has retired the old handle. The old record keeps ownership
        // until releaseMount succeeds, then module and resource cleanup can proceed.
        this.#failRecord(previous);
        const oldClean = await this.#recordLifecycle.cleanupFailedActivation(
          previous,
          traceId,
          operationId,
        );

        if (oldClean) {
          this.#capabilityManager.releaseProviderPins(retiredPin, previous.providerIds);
        } else {
          previous.pinOwnerId = retiredPin;
          const retired = this.#retiredInstances.get(moduleId) ?? [];

          retired.push(previous);
          this.#retiredInstances.set(moduleId, retired);
        }

        const retirementError =
          previous.mountReleaseFailure?.error ??
          previous.moduleDisposeFailure?.error ??
          previous.resourceReport?.failures[0]?.error;

        this.#emit(
          traceId,
          operationId,
          moduleId,
          previous,
          'replace',
          'retire',
          oldClean ? 'success' : 'failure',
          retirementError,
        );

        this.#emit(
          traceId,
          operationId,
          moduleId,
          record,
          'replace',
          'complete',
          'success',
          undefined,
          this.#monotonicNow() - startedAt,
        );
      } catch (cause) {
        if (!committed) {
          if (record) {
            if (record.state !== 'failed') {
              this.#failRecord(record);
            }

            const clean = await this.#recordLifecycle.cleanupFailedActivation(
              record,
              traceId,
              operationId,
            );

            if (!clean) {
              record.pinOwnerId = stagingPin;
              const retired = this.#retiredInstances.get(moduleId) ?? [];

              retired.push(record);
              this.#retiredInstances.set(moduleId, retired);
            } else {
              this.#capabilityManager.releaseProviderPins(stagingPin, integrations.providerIds);
            }
          } else {
            controller.abort('replacement staging failed');
            this.#capabilityManager.releaseProviderPins(stagingPin, integrations.providerIds);
          }
        } else if (record && this.#instances.get(moduleId) !== record) {
          // A commit call returned but violated its result contract (or publication failed).
          // Ownership is uncertain, so retain the staged record/token and its provider pins for
          // explicit cleanup rather than pretending the previous mount can be restored.
          if (record.state !== 'failed') {
            this.#failRecord(record);
          }

          record.pinOwnerId = stagingPin;
          const retired = this.#retiredInstances.get(moduleId) ?? [];

          retired.push(record);
          this.#retiredInstances.set(moduleId, retired);
        }

        const error =
          cause instanceof FMRRuntimeError
            ? cause
            : runtimeError(
                'REPLACEMENT_FAILED',
                'runtime',
                `replacement failed for '${moduleId}'` +
                  `${committed ? ' after commit' : ' before commit'}`,
                moduleId,
                cause,
                committed ? 'retirement' : phase,
              );

        this.#emit(
          traceId,
          operationId,
          moduleId,
          record ?? previous,
          'replace',
          'complete',
          'failure',
          error.toRuntimeError(),
          this.#monotonicNow() - startedAt,
        );
        throw error;
      } finally {
        if (this.#replacementControllers.get(moduleId) === controller) {
          this.#replacementControllers.delete(moduleId);
        }

        this.#diagnosticsStore.completeTrace(traceId);
        this.#refreshSnapshots();
      }
    });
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

  #snapshotRecord(
    record: RuntimeInstanceRecord,
    ownership: ModuleInstanceSnapshot['ownership'] = 'current',
  ): ModuleInstanceSnapshot {
    const cleanupStarted =
      record.state === 'failed' ||
      record.state === 'disposing' ||
      record.state === 'disposed' ||
      record.moduleDisposeAttempted ||
      record.resourceReport !== undefined ||
      record.preparedMount !== undefined ||
      record.mountedHandle !== undefined;
    const cleanup = cleanupStarted
      ? Object.freeze({
          mount:
            record.preparedMount !== undefined
              ? ('prepared' as const)
              : record.mountedHandle !== undefined
                ? ('published' as const)
                : ('none' as const),
          module: record.moduleDisposeFailure
            ? ('failed' as const)
            : record.moduleDisposed
              ? ('disposed' as const)
              : ('pending' as const),
          resources:
            record.resourceReport === undefined
              ? ('pending' as const)
              : record.resourceReport.failures.length > 0
                ? ('failed' as const)
                : ('disposed' as const),
          retryable: record.preparedMount !== undefined || record.mountedHandle !== undefined,
        })
      : undefined;

    return Object.freeze({
      moduleId: record.manifest.id,
      artifactId: record.manifest.artifact.id,
      instanceId: record.instanceId,
      generation: record.generation,
      state: record.state,
      ownership,
      ...(cleanup === undefined ? {} : { cleanup }),
      ...(record.mountTarget === undefined ? {} : { mountTargetId: record.mountTarget.id }),
    });
  }

  #snapshotInstances(): readonly ModuleInstanceSnapshot[] {
    const current = [...this.#instances.values()].map((record) =>
      this.#snapshotRecord(record, 'current'),
    );
    const retired = [...this.#retiredInstances.values()].flatMap((records) =>
      records.map((record) => this.#snapshotRecord(record, 'retired')),
    );

    return Object.freeze([...current, ...retired]);
  }

  #refreshSnapshots(): void {
    this.#diagnosticsStore.setInstances(this.#snapshotInstances());
  }

  #recordPlanDecisions(plan: ResolvedPlan): void {
    if (plan.decisions.length === 0) {
      return;
    }

    const traceId = this.#newId();
    const operationId = this.#newId();

    this.#diagnosticsStore.beginTrace(traceId);

    try {
      for (const decision of plan.decisions) {
        this.#diagnosticsStore.decide({
          traceId,
          operationId,
          subject: decision.capabilityId
            ? `capability:${decision.capabilityId}`
            : `module:${decision.moduleId ?? decision.requesterId ?? 'plan'}`,
          outcome: decision.kind === 'selected' ? 'selected' : 'omitted',
          reason: decision.reason,
          ...(decision.moduleId === undefined ? {} : { moduleId: decision.moduleId }),
          ...(decision.artifactId === undefined ? {} : { artifactId: decision.artifactId }),
          details: Object.freeze({
            kind: decision.kind,
            reason: decision.reason,
            registrySnapshotId: plan.registrySnapshotId,
            policyRevision: plan.policyRevision,
            ...(decision.requesterId === undefined ? {} : { requesterId: decision.requesterId }),
            ...(decision.moduleId === undefined ? {} : { moduleId: decision.moduleId }),
            ...(decision.capabilityId === undefined ? {} : { capabilityId: decision.capabilityId }),
            ...(decision.artifactId === undefined ? {} : { artifactId: decision.artifactId }),
          }),
        });
      }
    } finally {
      this.#diagnosticsStore.completeTrace(traceId);
    }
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
