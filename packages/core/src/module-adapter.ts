import type {
  LoadedModule,
  ModuleAdapter,
  ModuleInstance,
  RuntimeContext,
} from '@federated-module-runtime/contracts';
import { assertAdapter, integrationError } from './integration-validation.js';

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
