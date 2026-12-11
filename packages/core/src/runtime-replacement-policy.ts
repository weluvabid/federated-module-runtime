import type { ModuleAdapter, ModuleId, MountTarget } from '@federated-module-runtime/contracts';
import type { FMRRuntimeError } from './errors.js';
import type { ResolvedRuntimeCapabilities } from './runtime-capabilities.js';
import type { RuntimeInstanceRecord } from './runtime-record-lifecycle.js';

export interface RuntimeReplacementPolicyOptions {
  readonly createError: (
    code: 'REPLACEMENT_FAILED' | 'MOUNT_FAILED' | 'MOUNT_UNSUPPORTED',
    origin: 'runtime' | 'host' | 'adapter',
    message: string,
    moduleId: ModuleId,
    phase?: string,
  ) => FMRRuntimeError;
}

type MountableAdapter = Extract<ModuleAdapter, { readonly capabilities: { readonly mount: true } }>;

function isMountableAdapter(adapter: ModuleAdapter): adapter is MountableAdapter {
  return adapter.capabilities.mount;
}

/** Owns replacement preconditions before a new generation is staged. */
export class RuntimeReplacementPolicy {
  readonly #createError: RuntimeReplacementPolicyOptions['createError'];

  constructor(options: RuntimeReplacementPolicyOptions) {
    this.#createError = options.createError;
  }

  validateOwnership(
    moduleId: ModuleId,
    retiredGenerationCount: number,
    dependents: readonly ModuleId[],
  ): void {
    if (retiredGenerationCount > 0) {
      throw this.#createError(
        'REPLACEMENT_FAILED',
        'runtime',
        `module '${moduleId}' has an uncollected retired generation; retry its cleanup first`,
        moduleId,
        'retirement',
      );
    }

    if (dependents.length > 0) {
      throw this.#createError(
        'REPLACEMENT_FAILED',
        'runtime',
        `cannot replace '${moduleId}' while active dependents retain its generation: ${dependents.join(
          ', ',
        )}`,
        moduleId,
        'dependency-ownership',
      );
    }
  }

  validateAdapter(
    previous: RuntimeInstanceRecord,
    integrations: ResolvedRuntimeCapabilities,
    target: MountTarget | undefined,
  ): void {
    const moduleId = previous.manifest.id;

    if (previous.mountedHandle !== undefined) {
      if (
        !isMountableAdapter(previous.adapter) ||
        !previous.adapter.capabilities.atomicReplacement ||
        integrations.adapter !== previous.adapter ||
        !isMountableAdapter(integrations.adapter) ||
        !integrations.adapter.capabilities.atomicReplacement
      ) {
        throw this.#createError(
          'REPLACEMENT_FAILED',
          'adapter',
          `mounted module '${moduleId}' requires the same adapter with atomic replacement ` +
            'support',
          moduleId,
          'preflight',
        );
      }
    }

    if (previous.mountedHandle !== undefined && target === undefined) {
      throw this.#createError(
        'REPLACEMENT_FAILED',
        'runtime',
        `mounted module '${moduleId}' has no retained mount target`,
        moduleId,
        'preflight',
      );
    }

    if (target !== undefined) {
      if (typeof target.id !== 'string' || target.id.length === 0) {
        throw this.#createError(
          'MOUNT_FAILED',
          'host',
          'mount target id must be a non-empty string',
          moduleId,
        );
      }

      if (!integrations.adapter.capabilities.mount) {
        throw this.#createError(
          'MOUNT_UNSUPPORTED',
          'adapter',
          `adapter '${integrations.adapter.id}' does not support mounting`,
          moduleId,
        );
      }
    }
  }
}
