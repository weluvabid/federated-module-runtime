import type { Generation, ModuleId, RuntimeError } from '@federated-module-runtime/contracts';
import type { RuntimeInstanceRecord, RuntimeRecordLifecycle } from './runtime-record-lifecycle.js';

export interface RuntimeReplacementCommitOptions {
  readonly createId: () => string;
  readonly publish: (
    moduleId: ModuleId,
    replacement: RuntimeInstanceRecord,
    controller: AbortController,
    generation: Generation,
  ) => void;
  readonly acquireProviderPins: (owner: string, providers: readonly ModuleId[]) => void;
  readonly releaseProviderPins: (owner: string, providers: readonly ModuleId[]) => void;
  readonly failRecord: (record: RuntimeInstanceRecord) => void;
  readonly lifecycle: RuntimeRecordLifecycle;
  readonly getRetired: (moduleId: ModuleId) => RuntimeInstanceRecord[] | undefined;
  readonly setRetired: (moduleId: ModuleId, records: RuntimeInstanceRecord[]) => void;
  readonly emit: (
    traceId: string,
    operationId: string,
    moduleId: ModuleId,
    record: RuntimeInstanceRecord,
    phase: string,
    outcome: 'success' | 'failure',
    error?: RuntimeError,
    durationMs?: number,
  ) => void;
  readonly monotonicNow: () => number;
}

/** Owns the replacement publication boundary and retirement of the previous generation. */
export class RuntimeReplacementCommitter {
  readonly #options: RuntimeReplacementCommitOptions;

  constructor(options: RuntimeReplacementCommitOptions) {
    this.#options = options;
  }

  async commit(request: {
    readonly moduleId: ModuleId;
    readonly previous: RuntimeInstanceRecord;
    readonly replacement: RuntimeInstanceRecord;
    readonly controller: AbortController;
    readonly generation: Generation;
    readonly stagingPin: string;
    readonly providerIds: readonly ModuleId[];
    readonly traceId: string;
    readonly operationId: string;
    readonly startedAt: number;
  }): Promise<void> {
    const options = this.#options;
    const {
      moduleId,
      previous,
      replacement,
      controller,
      generation,
      stagingPin,
      providerIds,
      traceId,
      operationId,
      startedAt,
    } = request;

    // Publication is the linearization point: before this call the previous generation owns
    // the module ID; after it, all new operations observe the replacement generation.
    previous.controller.abort('module generation replaced');
    options.publish(moduleId, replacement, controller, generation);
    options.releaseProviderPins(stagingPin, providerIds);
    options.releaseProviderPins(moduleId, previous.providerIds);
    options.acquireProviderPins(moduleId, providerIds);

    // Keep the old generation's providers pinned until its own cleanup has completed.
    const retiredPin = `__fmr_retired_${options.createId()}`;

    options.acquireProviderPins(retiredPin, previous.providerIds);

    // The atomic adapter handoff has retired the old handle. The old record keeps ownership
    // until releaseMount succeeds, then module and resource cleanup can proceed.
    options.failRecord(previous);
    const oldClean = await options.lifecycle.cleanupFailedActivation(
      previous,
      traceId,
      operationId,
    );

    if (oldClean) {
      options.releaseProviderPins(retiredPin, previous.providerIds);
    } else {
      previous.pinOwnerId = retiredPin;
      const retired = options.getRetired(moduleId) ?? [];

      retired.push(previous);
      options.setRetired(moduleId, retired);
    }

    const retirementError =
      previous.mountReleaseFailure?.error ??
      previous.moduleDisposeFailure?.error ??
      previous.resourceReport?.failures[0]?.error;

    options.emit(
      traceId,
      operationId,
      moduleId,
      previous,
      'retire',
      oldClean ? 'success' : 'failure',
      retirementError,
    );
    options.emit(
      traceId,
      operationId,
      moduleId,
      replacement,
      'complete',
      'success',
      undefined,
      options.monotonicNow() - startedAt,
    );
  }
}
