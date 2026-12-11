import type { ModuleId, ResolvedModule } from '@federated-module-runtime/contracts';
import type { FMRRuntimeError } from './errors.js';

export interface RuntimeActivationPolicyOptions {
  readonly createError: (moduleId: ModuleId, message: string) => FMRRuntimeError;
}

/** Validates invariants shared by activation and replacement orchestration. */
export class RuntimeActivationPolicy {
  readonly #createError: RuntimeActivationPolicyOptions['createError'];

  constructor(options: RuntimeActivationPolicyOptions) {
    this.#createError = options.createError;
  }

  assertProviderSet(resolved: ResolvedModule, activeProviderIds: readonly ModuleId[]): void {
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

    if (expectedProviders.join('\u0000') !== activeProviderIds.join('\u0000')) {
      throw this.#createError(
        resolved.manifest.id,
        `active module '${resolved.manifest.id}' is pinned to a different dependency provider set`,
      );
    }
  }
}
