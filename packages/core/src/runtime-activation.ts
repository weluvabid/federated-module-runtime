import type {
  CapabilityBinding,
  CapabilityId,
  Generation,
  ModuleAdapter,
  ModuleId,
  ModuleLoader,
  ResolvedModule,
  RuntimeError,
} from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from './errors.js';
import { instantiateModule, loadModule } from './integrations.js';
import { ModuleResourceScope } from './resources.js';
import type { RuntimeActivationContextFactory } from './runtime-activation-context.js';
import type { RuntimeInstanceRecord } from './runtime-record-lifecycle.js';

export interface RuntimeActivationExecutorOptions {
  readonly activationContextFactory: RuntimeActivationContextFactory;
  readonly createId: () => string;
  readonly monotonicNow: () => number;
  readonly setState: (record: RuntimeInstanceRecord, next: 'initializing' | 'ready') => void;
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
  ) => void;
}

export interface RuntimeActivationRequest {
  readonly resolved: ResolvedModule;
  readonly generation: Generation;
  readonly controller: AbortController;
  readonly loader: ModuleLoader;
  readonly adapter: ModuleAdapter;
  readonly capabilities: ReadonlyMap<CapabilityId, CapabilityBinding>;
  readonly providerIds: readonly ModuleId[];
  readonly traceId: string;
  readonly operationId: string;
  readonly onRecordCreated: (record: RuntimeInstanceRecord) => void;
}

/** Owns the load → instantiate → initialize lifecycle for a new runtime generation. */
export class RuntimeActivationExecutor {
  readonly #activationContextFactory: RuntimeActivationContextFactory;
  readonly #createId: () => string;
  readonly #monotonicNow: () => number;
  readonly #setState: RuntimeActivationExecutorOptions['setState'];
  readonly #emit: RuntimeActivationExecutorOptions['emit'];

  constructor(options: RuntimeActivationExecutorOptions) {
    this.#activationContextFactory = options.activationContextFactory;
    this.#createId = options.createId;
    this.#monotonicNow = options.monotonicNow;
    this.#setState = options.setState;
    this.#emit = options.emit;
  }

  async execute(request: RuntimeActivationRequest): Promise<RuntimeInstanceRecord> {
    const {
      resolved,
      generation,
      controller,
      loader,
      adapter,
      capabilities,
      providerIds,
      traceId,
      operationId,
      onRecordCreated,
    } = request;
    const moduleId = resolved.manifest.id;
    const artifactId = resolved.manifest.artifact.id;
    const loadStartedAt = this.#monotonicNow();
    const loaded = await loadModule(
      loader,
      { manifest: resolved.manifest, operationId, generation },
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
      artifactId,
      generation,
    );

    if (controller.signal.aborted) {
      throw new FMRRuntimeError({
        code: 'OPERATION_CANCELLED',
        origin: 'runtime',
        message: `activation of '${moduleId}' was cancelled after loading`,
        moduleId,
        cause: controller.signal.reason,
        phase: 'load',
      });
    }

    const instanceId = this.#createId();
    const resources = new ModuleResourceScope();
    const activationContext = this.#activationContextFactory.create(
      resolved,
      instanceId,
      generation,
      controller.signal,
      resources,
      capabilities,
    );
    const { context, published } = activationContext;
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
      artifactId,
      generation,
    );

    const record: RuntimeInstanceRecord = {
      manifest: resolved.manifest,
      instanceId,
      generation,
      controller,
      resources,
      context,
      instance,
      adapter,
      capabilities: published,
      providerIds,
      state: 'created',
      moduleDisposeAttempted: false,
      moduleDisposed: false,
    };

    onRecordCreated(record);
    this.#setState(record, 'initializing');
    activationContext.setInitializing(true);

    try {
      if (controller.signal.aborted) {
        throw new FMRRuntimeError({
          code: 'OPERATION_CANCELLED',
          origin: 'runtime',
          message: `activation of '${moduleId}' was cancelled after instantiation`,
          moduleId,
          cause: controller.signal.reason,
          phase: 'instantiate',
        });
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
      activationContext.setInitializing(false);
    }

    if (controller.signal.aborted) {
      throw new FMRRuntimeError({
        code: 'OPERATION_CANCELLED',
        origin: 'runtime',
        message: `initialization of '${moduleId}' completed after cancellation`,
        moduleId,
        cause: controller.signal.reason,
        phase: 'initialize',
      });
    }

    this.#setState(record, 'ready');

    return record;
  }
}
