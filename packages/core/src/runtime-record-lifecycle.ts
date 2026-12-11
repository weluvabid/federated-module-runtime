import type {
  CapabilityBinding,
  CapabilityId,
  Generation,
  InstanceDisposalFailure,
  InstanceDisposalReport,
  ModuleAdapter,
  ModuleId,
  ModuleInstance,
  ModuleLifecycleState,
  MountCommitResult,
  MountTarget,
  PreparedMount,
  ResolvedModule,
  ResourceCleanupContext,
  RuntimeContext,
  RuntimeError,
  RuntimeEvent,
} from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from './errors.js';
import type { ModuleResourceScope } from './resources.js';

export interface RuntimeInstanceRecord {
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
  mountReleaseFailure?: InstanceDisposalFailure;
  /** Provider pin owner for an uncollected retired generation. */
  pinOwnerId?: ModuleId;
  preparedMount?: PreparedMount;
  mountTarget?: MountTarget;
  mountedHandle?: { readonly value: unknown };
}

type MountableAdapter = Extract<ModuleAdapter, { readonly capabilities: { readonly mount: true } }>;

function isMountableAdapter(adapter: ModuleAdapter): adapter is MountableAdapter {
  return adapter.capabilities.mount;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOpaqueToken(value: unknown): value is { readonly value: unknown } {
  return isObject(value) && Object.hasOwn(value, 'value');
}

function createCleanupRuntimeContext(context: RuntimeContext): RuntimeContext {
  return Object.freeze({ ...context, signal: new AbortController().signal });
}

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

export interface RuntimeRecordLifecycleOptions {
  readonly setState: (record: RuntimeInstanceRecord, next: ModuleLifecycleState) => void;
  readonly failPartialMount: (record: RuntimeInstanceRecord) => void;
  readonly emit: (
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
  ) => RuntimeEvent;
}

export class RuntimeRecordLifecycle {
  readonly #setState: RuntimeRecordLifecycleOptions['setState'];
  readonly #failPartialMount: RuntimeRecordLifecycleOptions['failPartialMount'];
  readonly #emit: RuntimeRecordLifecycleOptions['emit'];

  constructor(options: RuntimeRecordLifecycleOptions) {
    this.#setState = options.setState;
    this.#failPartialMount = options.failPartialMount;
    this.#emit = options.emit;
  }

  async mountRecord(record: RuntimeInstanceRecord, target: MountTarget): Promise<void> {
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
            true,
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

  async disposeRecord(
    record: RuntimeInstanceRecord,
    moduleId: ModuleId,
  ): Promise<InstanceDisposalReport> {
    const cleanupRuntimeContext = createCleanupRuntimeContext(record.context);
    const failures: InstanceDisposalFailure[] = [];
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

    return Object.freeze({
      mountReleased,
      moduleDisposed: record.moduleDisposed,
      resources:
        record.resourceReport ??
        Object.freeze({
          attempted: 0,
          disposed: 0,
          failures: Object.freeze([]),
        }),
      failures: Object.freeze(failures),
    });
  }

  async cleanupFailedActivation(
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
        delete record.mountReleaseFailure;
      } catch (cause) {
        record.mountReleaseFailure = Object.freeze({
          phase: 'mount-release',
          error: runtimeError(
            'DISPOSAL_FAILED',
            'adapter',
            `adapter '${record.adapter.id}' could not abort a prepared mount`,
            record.manifest.id,
            cause,
            'mount-abort',
            true,
          ).toRuntimeError(),
        });
        this.#emit(
          traceId,
          operationId,
          record.manifest.id,
          record,
          'activate-cleanup',
          'mount-abort',
          'failure',
          record.mountReleaseFailure.error,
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
        delete record.mountReleaseFailure;
      } catch (cause) {
        record.mountReleaseFailure = Object.freeze({
          phase: 'mount-release',
          error: runtimeError(
            'DISPOSAL_FAILED',
            'adapter',
            `adapter '${record.adapter.id}' could not release a partially committed mount`,
            record.manifest.id,
            cause,
            'mount-release',
            true,
          ).toRuntimeError(),
        });
        this.#emit(
          traceId,
          operationId,
          record.manifest.id,
          record,
          'activate-cleanup',
          'mount-release',
          'failure',
          record.mountReleaseFailure.error,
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
}
