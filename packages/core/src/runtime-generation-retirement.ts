import type {
  InstanceDisposalFailure,
  InstanceDisposalReport,
  ModuleId,
  RuntimeError,
} from '@federated-module-runtime/contracts';
import type { RuntimeInstanceRecord, RuntimeRecordLifecycle } from './runtime-record-lifecycle.js';

const EMPTY_RESOURCE_REPORT = Object.freeze({
  attempted: 0,
  disposed: 0,
  failures: Object.freeze([]),
});

export interface RuntimeGenerationRetirementOptions {
  readonly createId: () => string;
  readonly acquireProviderPins: (owner: string, providers: readonly ModuleId[]) => void;
  readonly releaseProviderPins: (owner: string, providers: readonly ModuleId[]) => void;
  readonly failRecord: (record: RuntimeInstanceRecord) => void;
  readonly lifecycle: RuntimeRecordLifecycle;
  readonly getRetired: (moduleId: ModuleId) => RuntimeInstanceRecord[] | undefined;
  readonly setRetired: (moduleId: ModuleId, records: RuntimeInstanceRecord[] | undefined) => void;
  readonly emitRetirement: (
    traceId: string,
    operationId: string,
    moduleId: ModuleId,
    record: RuntimeInstanceRecord,
    outcome: 'success' | 'failure',
    error?: RuntimeError,
  ) => void;
}

/** Owns retention, cleanup retries and provider-pin release for non-active generations. */
export class RuntimeGenerationRetirement {
  readonly #options: RuntimeGenerationRetirementOptions;

  constructor(options: RuntimeGenerationRetirementOptions) {
    this.#options = options;
  }

  retain(moduleId: ModuleId, record: RuntimeInstanceRecord, pinOwner: string): void {
    record.pinOwnerId = pinOwner;
    const retired = this.#options.getRetired(moduleId) ?? [];

    if (!retired.includes(record)) {
      retired.push(record);
      this.#options.setRetired(moduleId, retired);
    }
  }

  async retire(request: {
    readonly moduleId: ModuleId;
    readonly previous: RuntimeInstanceRecord;
    readonly traceId: string;
    readonly operationId: string;
  }): Promise<boolean> {
    const options = this.#options;
    const { moduleId, previous, traceId, operationId } = request;
    const retiredPin = `__fmr_retired_${options.createId()}`;

    // Retain provider ownership before cleanup can invoke user code or fail.
    options.acquireProviderPins(retiredPin, previous.providerIds);
    options.failRecord(previous);
    const clean = await options.lifecycle.cleanupFailedActivation(previous, traceId, operationId);

    if (clean) {
      options.releaseProviderPins(retiredPin, previous.providerIds);
    } else {
      this.retain(moduleId, previous, retiredPin);
    }

    const error =
      previous.mountReleaseFailure?.error ??
      previous.moduleDisposeFailure?.error ??
      previous.resourceReport?.failures[0]?.error;

    options.emitRetirement(
      traceId,
      operationId,
      moduleId,
      previous,
      clean ? 'success' : 'failure',
      error,
    );

    return clean;
  }

  async retry(
    moduleId: ModuleId,
    traceId: string,
    operationId: string,
  ): Promise<readonly InstanceDisposalReport[]> {
    const retired = this.#options.getRetired(moduleId) ?? [];

    if (retired.length === 0) {
      return Object.freeze([]);
    }

    const remaining: RuntimeInstanceRecord[] = [];
    const reports: InstanceDisposalReport[] = [];

    for (const record of retired) {
      if (record.state !== 'failed') {
        this.#options.failRecord(record);
      }

      const complete = await this.#options.lifecycle.cleanupFailedActivation(
        record,
        traceId,
        operationId,
      );

      if (complete && record.pinOwnerId) {
        this.#options.releaseProviderPins(record.pinOwnerId, record.providerIds);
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
      this.#options.setRetired(moduleId, remaining);
    } else {
      this.#options.setRetired(moduleId, undefined);
    }

    return Object.freeze(reports);
  }
}
