import type {
  LoadedModule,
  LoadRequest,
  ModuleAdapter,
  ModuleInstance,
  ModuleLoader,
  ModuleManifest,
  RuntimeContext,
} from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from './errors.js';
import { canonicalManifest, normalizeManifest } from './manifest.js';
import type { ModuleAdapterRegistry } from './module-adapter-registry.js';
import type { ModuleLoaderRegistry } from './module-loader-registry.js';
import { assertAdapter, assertLoader, integrationError } from './integration-validation.js';
export { ModuleAdapterRegistry } from './module-adapter-registry.js';
export { ModuleLoaderRegistry } from './module-loader-registry.js';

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
