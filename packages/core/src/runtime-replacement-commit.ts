import type { Generation, ModuleId } from '@federated-module-runtime/contracts';
import type { RuntimeInstanceRecord } from './runtime-record-lifecycle.js';
import type { RuntimeGenerationRetirement } from './runtime-generation-retirement.js';

export interface RuntimeReplacementCommitOptions {
  readonly retirement: RuntimeGenerationRetirement;
  readonly acquireProviderPins: (owner: string, providers: readonly ModuleId[]) => void;
  readonly releaseProviderPins: (owner: string, providers: readonly ModuleId[]) => void;
  readonly publish: (
    moduleId: ModuleId,
    replacement: RuntimeInstanceRecord,
    controller: AbortController,
    generation: Generation,
  ) => void;
  readonly emitComplete: (
    traceId: string,
    operationId: string,
    moduleId: ModuleId,
    record: RuntimeInstanceRecord,
    durationMs: number,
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

    await options.retirement.retire({ moduleId, previous, traceId, operationId });

    options.emitComplete(
      traceId,
      operationId,
      moduleId,
      replacement,
      options.monotonicNow() - startedAt,
    );
  }
}
