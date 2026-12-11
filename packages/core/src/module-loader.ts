import type {
  LoadedModule,
  LoadRequest,
  ModuleLoader,
  ModuleManifest,
} from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from './errors.js';
import { canonicalManifest, normalizeManifest } from './manifest.js';
import { assertLoader, integrationError } from './integration-validation.js';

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
