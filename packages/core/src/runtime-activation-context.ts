import type {
  CapabilityAccess,
  CapabilityBinding,
  CapabilityId,
  Generation,
  ModuleId,
  ResolvedModule,
  RuntimeContext,
} from '@federated-module-runtime/contracts';
import type { FMRRuntimeError } from './errors.js';
import { validateSemanticVersion } from './semver.js';
import type { ModuleResourceScope } from './resources.js';

export interface RuntimeActivationContextOptions {
  readonly createError: (
    code: 'INVALID_CAPABILITY_PUBLICATION',
    origin: 'module',
    message: string,
    moduleId: ModuleId,
    cause?: unknown,
  ) => FMRRuntimeError;
}

export interface RuntimeActivationContext {
  readonly context: RuntimeContext;
  readonly published: Map<CapabilityId, CapabilityBinding>;
  setInitializing(initializing: boolean): void;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sameVersion(
  left: CapabilityBinding['version'],
  right: CapabilityBinding['version'],
): boolean {
  return (
    left.major === right.major &&
    left.minor === right.minor &&
    left.patch === right.patch &&
    (left.prerelease ?? []).join('.') === (right.prerelease ?? []).join('.')
  );
}

function freezeVersion(version: CapabilityBinding['version']): CapabilityBinding['version'] {
  return Object.freeze({
    major: version.major,
    minor: version.minor,
    patch: version.patch,
    ...(version.prerelease === undefined
      ? {}
      : { prerelease: Object.freeze([...version.prerelease]) }),
  });
}

/** Owns the module-facing activation context and capability publication contract. */
export class RuntimeActivationContextFactory {
  readonly #createError: RuntimeActivationContextOptions['createError'];

  constructor(options: RuntimeActivationContextOptions) {
    this.#createError = options.createError;
  }

  create(
    resolved: ResolvedModule,
    instanceId: string,
    generation: Generation,
    signal: AbortSignal,
    resources: ModuleResourceScope,
    capabilities: ReadonlyMap<CapabilityId, CapabilityBinding>,
  ): RuntimeActivationContext {
    const moduleId = resolved.manifest.id;
    const published = new Map<CapabilityId, CapabilityBinding>();
    let initializing = false;
    const capabilityAccess: CapabilityAccess = Object.freeze({
      get: (id: CapabilityId) => capabilities.get(id),
    });
    const context: RuntimeContext = Object.freeze({
      moduleId,
      artifact: resolved.manifest.artifact,
      instanceId,
      generation,
      signal,
      resources,
      capabilities: capabilityAccess,
      publishCapability: (binding: CapabilityBinding) => {
        if (!initializing) {
          throw this.#createError(
            'INVALID_CAPABILITY_PUBLICATION',
            'module',
            'capabilities may only be published during initialize()',
            moduleId,
          );
        }

        if (!isObject(binding) || typeof binding.id !== 'string') {
          throw this.#createError(
            'INVALID_CAPABILITY_PUBLICATION',
            'module',
            'published capability binding is invalid',
            moduleId,
          );
        }

        try {
          validateSemanticVersion(binding.version, `published capability '${binding.id}'.version`);
        } catch (cause) {
          throw this.#createError(
            'INVALID_CAPABILITY_PUBLICATION',
            'module',
            `module '${moduleId}' published an invalid capability version`,
            moduleId,
            cause,
          );
        }

        const declaration = resolved.manifest.provides?.find((item) => item.id === binding.id);

        if (!declaration || !sameVersion(declaration.version, binding.version)) {
          throw this.#createError(
            'INVALID_CAPABILITY_PUBLICATION',
            'module',
            `module '${moduleId}' published undeclared or incompatible capability '${binding.id}'`,
            moduleId,
          );
        }

        if (published.has(binding.id)) {
          throw this.#createError(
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

    return {
      context,
      published,
      setInitializing: (value) => {
        initializing = value;
      },
    };
  }
}
