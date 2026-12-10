import type {
  LoadedModule,
  LoadRequest,
  ModuleAdapter,
  ModuleInstance,
  ModuleLoader,
  ModuleManifest,
  ModuleId,
  RuntimeContext,
} from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from './errors.js';
import { canonicalManifest, normalizeManifest } from './manifest.js';

const INTEGRATION_ID_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const SUPPORTED_INTEGRATION_CONTRACT_VERSION = 1;

type IntegrationKind = 'loader' | 'adapter';

function integrationError(
  code:
    | 'LOADER_NOT_FOUND'
    | 'ADAPTER_NOT_FOUND'
    | 'INCOMPATIBLE_INTEGRATION'
    | 'INVALID_INTEGRATION'
    | 'REGISTRY_CONFLICT'
    | 'INVALID_LOADER_RESULT'
    | 'LOAD_FAILED'
    | 'OPERATION_CANCELLED'
    | 'INSTANTIATION_FAILED'
    | 'INVALID_ADAPTER_RESULT',
  kind: IntegrationKind,
  message: string,
  moduleId?: ModuleId,
  cause?: unknown,
): FMRRuntimeError {
  return new FMRRuntimeError({
    code,
    origin: kind,
    message,
    ...(moduleId === undefined ? {} : { moduleId }),
    ...(cause === undefined ? {} : { cause }),
  });
}

function assertIntegrationIdentity(
  value: unknown,
  kind: IntegrationKind,
): asserts value is { readonly id: string; readonly contractVersion: number } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw integrationError('INVALID_INTEGRATION', kind, `${kind} integration must be an object`);
  }

  const candidate = value as { readonly id?: unknown; readonly contractVersion?: unknown };

  if (
    typeof candidate.id !== 'string' ||
    candidate.id.length > 160 ||
    !INTEGRATION_ID_PATTERN.test(candidate.id)
  ) {
    throw integrationError('INVALID_INTEGRATION', kind, `${kind} integration id is invalid`);
  }

  if (candidate.contractVersion !== SUPPORTED_INTEGRATION_CONTRACT_VERSION) {
    throw integrationError(
      'INCOMPATIBLE_INTEGRATION',
      kind,
      `${kind} '${candidate.id}' uses contract version ${String(candidate.contractVersion)}; ` +
        `FMR supports ${SUPPORTED_INTEGRATION_CONTRACT_VERSION}`,
    );
  }
}

function assertCallable(value: unknown, method: string, kind: IntegrationKind, id: string): void {
  if (typeof value !== 'function') {
    throw integrationError(
      'INVALID_INTEGRATION',
      kind,
      `${kind} '${id}' must implement ${method}()`,
    );
  }
}

function assertAdapterCapabilities(adapter: ModuleAdapter): void {
  const capabilities = adapter.capabilities;

  if (
    typeof capabilities !== 'object' ||
    capabilities === null ||
    Object.getPrototypeOf(capabilities) !== Object.prototype ||
    Object.keys(capabilities).some((key) => key !== 'mount' && key !== 'atomicReplacement') ||
    typeof capabilities.mount !== 'boolean' ||
    typeof capabilities.atomicReplacement !== 'boolean' ||
    (capabilities.atomicReplacement && !capabilities.mount)
  ) {
    throw integrationError(
      'INVALID_INTEGRATION',
      'adapter',
      `adapter '${adapter.id}' declares invalid capabilities`,
    );
  }

  const mountMethods = ['prepareMount', 'commitMount', 'abortMount', 'releaseMount'] as const;

  if (!capabilities.mount) {
    for (const method of mountMethods) {
      if (adapter[method] !== undefined) {
        throw integrationError(
          'INVALID_INTEGRATION',
          'adapter',
          `adapter '${adapter.id}' declares mount:false but implements ${method}()`,
        );
      }
    }

    return;
  }

  for (const method of mountMethods) {
    assertCallable(adapter[method], method, 'adapter', adapter.id);
  }
}

function assertAdapter(adapter: unknown): asserts adapter is ModuleAdapter {
  assertIntegrationIdentity(adapter, 'adapter');
  const candidate = adapter as ModuleAdapter;

  assertCallable(candidate.instantiate, 'instantiate', 'adapter', candidate.id);
  assertAdapterCapabilities(candidate);
}

function assertLoader(loader: unknown): asserts loader is ModuleLoader {
  assertIntegrationIdentity(loader, 'loader');
  const candidate = loader as ModuleLoader;

  assertCallable(candidate.load, 'load', 'loader', candidate.id);
}

function assertId(id: string, kind: IntegrationKind): void {
  if (typeof id !== 'string' || !INTEGRATION_ID_PATTERN.test(id) || id.length > 160) {
    throw integrationError('INVALID_INTEGRATION', kind, `${kind} id is invalid`);
  }
}

/**
 * Registry for acquisition integrations. Duplicate IDs cannot silently replace an owner:
 * callers must unregister the current instance before registering a replacement.
 */
export class ModuleLoaderRegistry {
  #loaders = new Map<string, ModuleLoader>();

  register(input: unknown): void {
    assertLoader(input);
    const existing = this.#loaders.get(input.id);

    if (existing === input) {
      return;
    }

    if (existing !== undefined) {
      throw integrationError(
        'REGISTRY_CONFLICT',
        'loader',
        `loader '${input.id}' is already registered by another integration instance`,
      );
    }

    this.#loaders.set(input.id, input);
  }

  get(id: string): ModuleLoader | undefined {
    assertId(id, 'loader');
    const loader = this.#loaders.get(id);

    if (loader !== undefined) {
      assertLoader(loader);

      if (loader.id !== id) {
        throw integrationError(
          'REGISTRY_CONFLICT',
          'loader',
          `registered loader identity changed from '${id}' to '${loader.id}'`,
        );
      }
    }

    return loader;
  }

  require(id: string, moduleId?: ModuleId): ModuleLoader {
    const loader = this.get(id);

    if (loader === undefined) {
      throw integrationError(
        'LOADER_NOT_FOUND',
        'loader',
        `loader '${id}' is not registered`,
        moduleId,
      );
    }

    return loader;
  }

  unregister(id: string, expected?: ModuleLoader): boolean {
    assertId(id, 'loader');
    const existing = this.#loaders.get(id);

    if (existing === undefined) {
      return false;
    }

    if (expected !== undefined && existing !== expected) {
      throw integrationError(
        'REGISTRY_CONFLICT',
        'loader',
        `refusing to unregister loader '${id}': integration ownership changed`,
      );
    }

    return this.#loaders.delete(id);
  }
}

/**
 * Registry for framework adapters. Adapter ownership is explicit and duplicate IDs cannot
 * replace a live integration instance implicitly.
 */
export class ModuleAdapterRegistry {
  #adapters = new Map<string, ModuleAdapter>();

  register(input: unknown): void {
    assertAdapter(input);
    const existing = this.#adapters.get(input.id);

    if (existing === input) {
      return;
    }

    if (existing !== undefined) {
      throw integrationError(
        'REGISTRY_CONFLICT',
        'adapter',
        `adapter '${input.id}' is already registered by another integration instance`,
      );
    }

    this.#adapters.set(input.id, input);
  }

  get(id: string): ModuleAdapter | undefined {
    assertId(id, 'adapter');
    const adapter = this.#adapters.get(id);

    if (adapter !== undefined) {
      assertAdapter(adapter);

      if (adapter.id !== id) {
        throw integrationError(
          'REGISTRY_CONFLICT',
          'adapter',
          `registered adapter identity changed from '${id}' to '${adapter.id}'`,
        );
      }
    }

    return adapter;
  }

  require(id: string, moduleId?: ModuleId): ModuleAdapter {
    const adapter = this.get(id);

    if (adapter === undefined) {
      throw integrationError(
        'ADAPTER_NOT_FOUND',
        'adapter',
        `adapter '${id}' is not registered`,
        moduleId,
      );
    }

    return adapter;
  }

  unregister(id: string, expected?: ModuleAdapter): boolean {
    assertId(id, 'adapter');
    const existing = this.#adapters.get(id);

    if (existing === undefined) {
      return false;
    }

    if (expected !== undefined && existing !== expected) {
      throw integrationError(
        'REGISTRY_CONFLICT',
        'adapter',
        `refusing to unregister adapter '${id}': integration ownership changed`,
      );
    }

    return this.#adapters.delete(id);
  }
}

export interface ResolvedIntegrations {
  readonly loader: ModuleLoader;
  readonly adapter: ModuleAdapter;
}

/** Resolves the exact integrations named by a normalized manifest. */
export function resolveIntegrations(
  manifest: ModuleManifest,
  loaders: ModuleLoaderRegistry,
  adapters: ModuleAdapterRegistry,
): ResolvedIntegrations {
  return Object.freeze({
    loader: loaders.require(manifest.loader.id, manifest.id),
    adapter: adapters.require(manifest.adapter.id, manifest.id),
  });
}

function normalizeLoadedModule(expectedManifest: ModuleManifest, value: unknown): LoadedModule {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw integrationError(
      'INVALID_LOADER_RESULT',
      'loader',
      'loader result must be an object containing manifest and value',
      expectedManifest.id,
    );
  }

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) {
    throw integrationError(
      'INVALID_LOADER_RESULT',
      'loader',
      'loader result must be a plain object',
      expectedManifest.id,
    );
  }

  const result = value as Record<string, unknown>;

  for (const key of Reflect.ownKeys(result)) {
    const descriptor =
      typeof key === 'string' ? Object.getOwnPropertyDescriptor(result, key) : undefined;

    if (
      (key !== 'manifest' && key !== 'value') ||
      !descriptor ||
      !descriptor.enumerable ||
      !('value' in descriptor)
    ) {
      throw integrationError(
        'INVALID_LOADER_RESULT',
        'loader',
        'loader result must contain only enumerable manifest and value data properties',
        expectedManifest.id,
      );
    }
  }

  if (!Object.hasOwn(result, 'manifest') || !Object.hasOwn(result, 'value')) {
    throw integrationError(
      'INVALID_LOADER_RESULT',
      'loader',
      'loader result must contain exactly manifest and value',
      expectedManifest.id,
    );
  }

  let manifest: ModuleManifest;

  try {
    manifest = normalizeManifest(result['manifest']);
  } catch (cause) {
    throw integrationError(
      'INVALID_LOADER_RESULT',
      'loader',
      'loader returned an invalid manifest',
      expectedManifest.id,
      cause,
    );
  }

  let selectedManifest: ModuleManifest;

  try {
    selectedManifest = normalizeManifest(expectedManifest);
  } catch (cause) {
    throw integrationError(
      'INVALID_LOADER_RESULT',
      'loader',
      'selected manifest is invalid at the loader boundary',
      expectedManifest.id,
      cause,
    );
  }

  if (canonicalManifest(manifest) !== canonicalManifest(selectedManifest)) {
    throw integrationError(
      'INVALID_LOADER_RESULT',
      'loader',
      `loader returned metadata that does not match ${expectedManifest.id}@` +
        `${expectedManifest.version.major}.${expectedManifest.version.minor}.` +
        `${expectedManifest.version.patch}`,
      expectedManifest.id,
    );
  }

  return Object.freeze({ manifest: selectedManifest, value: result['value'] });
}

/** Invokes a loader and normalizes its output into the exact manifest selected by the planner. */
export async function loadModule(
  loader: ModuleLoader,
  request: LoadRequest,
  signal: AbortSignal,
): Promise<LoadedModule> {
  assertLoader(loader);
  const moduleId = request.manifest.id;

  if (loader.id !== request.manifest.loader.id) {
    throw integrationError(
      'INVALID_LOADER_RESULT',
      'loader',
      `loader '${loader.id}' does not own manifest integration '${request.manifest.loader.id}'`,
      moduleId,
    );
  }

  if (signal.aborted) {
    throw integrationError(
      'OPERATION_CANCELLED',
      'loader',
      `loading '${moduleId}' was cancelled before invocation`,
      moduleId,
      signal.reason,
    );
  }

  let result: unknown;

  try {
    result = await loader.load(request, signal);
  } catch (cause) {
    if (signal.aborted) {
      throw integrationError(
        'OPERATION_CANCELLED',
        'loader',
        `loading '${moduleId}' was cancelled`,
        moduleId,
        cause,
      );
    }

    throw integrationError(
      'LOAD_FAILED',
      'loader',
      `loader '${loader.id}' failed to load '${moduleId}'`,
      moduleId,
      cause,
    );
  }

  if (signal.aborted) {
    throw integrationError(
      'OPERATION_CANCELLED',
      'loader',
      `loading '${moduleId}' completed after cancellation`,
      moduleId,
      signal.reason,
    );
  }

  try {
    return normalizeLoadedModule(request.manifest, result);
  } catch (cause) {
    if (cause instanceof FMRRuntimeError) {
      throw cause;
    }

    throw integrationError(
      'INVALID_LOADER_RESULT',
      'loader',
      `loader '${loader.id}' returned an unreadable result for '${moduleId}'`,
      moduleId,
      cause,
    );
  }
}

function isModuleInstance(value: unknown): value is ModuleInstance {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const candidate = value as Record<string, unknown>;

  return (
    typeof candidate['initialize'] === 'function' &&
    typeof candidate['dispose'] === 'function' &&
    (candidate['prepare'] === undefined || typeof candidate['prepare'] === 'function') &&
    (candidate['update'] === undefined || typeof candidate['update'] === 'function')
  );
}

/**
 * Instantiates a normalized loader result and attributes adapter failures to the adapter.
 * If cancellation races with a successful instantiation, the instance is returned so the runtime
 * can dispose it; silently dropping an adapter-created instance would leak its owned resources.
 */
export async function instantiateModule(
  adapter: ModuleAdapter,
  loaded: LoadedModule,
  context: RuntimeContext,
): Promise<ModuleInstance> {
  const moduleId = loaded.manifest.id;

  assertAdapter(adapter);

  if (adapter.id !== loaded.manifest.adapter.id) {
    throw integrationError(
      'INVALID_ADAPTER_RESULT',
      'adapter',
      `adapter '${adapter.id}' does not own manifest integration '${loaded.manifest.adapter.id}'`,
      moduleId,
    );
  }

  if (context.signal.aborted) {
    throw integrationError(
      'OPERATION_CANCELLED',
      'adapter',
      `instantiation of '${moduleId}' was cancelled before invocation`,
      moduleId,
      context.signal.reason,
    );
  }

  let instance: unknown;

  try {
    instance = await adapter.instantiate(loaded, context);
  } catch (cause) {
    if (context.signal.aborted) {
      throw integrationError(
        'OPERATION_CANCELLED',
        'adapter',
        `instantiation of '${moduleId}' was cancelled`,
        moduleId,
        cause,
      );
    }

    throw integrationError(
      'INSTANTIATION_FAILED',
      'adapter',
      `adapter '${adapter.id}' failed to instantiate '${moduleId}'`,
      moduleId,
      cause,
    );
  }

  let validInstance = false;

  try {
    validInstance = isModuleInstance(instance);
  } catch (cause) {
    throw integrationError(
      'INVALID_ADAPTER_RESULT',
      'adapter',
      `adapter '${adapter.id}' returned an unreadable module instance for '${moduleId}'`,
      moduleId,
      cause,
    );
  }

  if (!validInstance) {
    throw integrationError(
      'INVALID_ADAPTER_RESULT',
      'adapter',
      `adapter '${adapter.id}' returned an invalid module instance for '${moduleId}'`,
      moduleId,
    );
  }

  return instance as ModuleInstance;
}
