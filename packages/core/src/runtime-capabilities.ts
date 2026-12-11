import type {
  CapabilityBinding,
  CapabilityId,
  ModuleAdapter,
  ModuleId,
  ModuleLoader,
  ModuleLifecycleState,
  ResolvedModule,
} from '@federated-module-runtime/contracts';
import type { ModuleAdapterRegistry, ModuleLoaderRegistry } from './integrations.js';
import { satisfiesVersionRange, validateSemanticVersion } from './semver.js';

export interface CapabilityProviderRecord {
  readonly state: ModuleLifecycleState;
  readonly capabilities: ReadonlyMap<CapabilityId, CapabilityBinding>;
}

export interface ResolvedRuntimeCapabilities {
  readonly loader: ModuleLoader;
  readonly adapter: ModuleAdapter;
  readonly capabilities: Map<CapabilityId, CapabilityBinding>;
  readonly providerIds: readonly ModuleId[];
}

interface RuntimeCapabilityManagerOptions {
  readonly loaders: ModuleLoaderRegistry;
  readonly adapters: ModuleAdapterRegistry;
  readonly getInstance: (moduleId: ModuleId) => CapabilityProviderRecord | undefined;
  readonly isDisposeRequested: (moduleId: ModuleId) => boolean;
  readonly createError: (
    code: 'DEPENDENCY_CONFLICT' | 'CAPABILITY_UNAVAILABLE',
    message: string,
    moduleId: ModuleId,
  ) => Error;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

/** Owns capability resolution, host capability validation, and provider-generation pins. */
export class RuntimeCapabilityManager {
  readonly #loaders: ModuleLoaderRegistry;
  readonly #adapters: ModuleAdapterRegistry;
  readonly #getInstance: RuntimeCapabilityManagerOptions['getInstance'];
  readonly #isDisposeRequested: RuntimeCapabilityManagerOptions['isDisposeRequested'];
  readonly #createError: RuntimeCapabilityManagerOptions['createError'];
  readonly #hostCapabilities = new Map<CapabilityId, CapabilityBinding>();
  readonly #dependents = new Map<ModuleId, Set<ModuleId>>();

  constructor(options: RuntimeCapabilityManagerOptions) {
    this.#loaders = options.loaders;
    this.#adapters = options.adapters;
    this.#getInstance = options.getInstance;
    this.#isDisposeRequested = options.isDisposeRequested;
    this.#createError = options.createError;
  }

  registerHostCapability(binding: CapabilityBinding): void {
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

  resolve(resolved: ResolvedModule): ResolvedRuntimeCapabilities {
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
      const providerRecord = providerId === undefined ? undefined : this.#getInstance(providerId);

      if (providerId !== undefined) {
        if (
          !providerRecord ||
          this.#isDisposeRequested(providerId) ||
          (providerRecord.state !== 'ready' && providerRecord.state !== 'mounted')
        ) {
          throw this.#createError(
            'DEPENDENCY_CONFLICT',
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
        throw this.#createError(
          'CAPABILITY_UNAVAILABLE',
          `resolved capability '${dependency.capabilityId}' is not published by its selected provider`,
          resolved.manifest.id,
        );
      }

      const requirement = resolved.manifest.requires?.find(
        (item) => item.id === dependency.capabilityId,
      );

      if (!requirement || !satisfiesVersionRange(binding.version, requirement.version)) {
        throw this.#createError(
          'CAPABILITY_UNAVAILABLE',
          `capability '${dependency.capabilityId}' does not satisfy the manifest requirement`,
          resolved.manifest.id,
        );
      }

      capabilities.set(dependency.capabilityId, binding);
    }

    return {
      loader,
      adapter,
      capabilities,
      providerIds: Object.freeze([...providerIds].sort()),
    };
  }

  acquireProviderPins(moduleId: ModuleId, providerIds: readonly ModuleId[]): void {
    for (const providerId of providerIds) {
      const dependents = this.#dependents.get(providerId) ?? new Set<ModuleId>();

      dependents.add(moduleId);
      this.#dependents.set(providerId, dependents);
    }
  }

  releaseProviderPins(moduleId: ModuleId, providerIds: readonly ModuleId[]): void {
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

  getDependents(moduleId: ModuleId): readonly ModuleId[] {
    return Object.freeze([...(this.#dependents.get(moduleId) ?? [])].sort());
  }
}
