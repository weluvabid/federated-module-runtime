import type { ModuleAdapter, ModuleLoader, ModuleId } from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from './errors.js';

const INTEGRATION_ID_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const SUPPORTED_INTEGRATION_CONTRACT_VERSION = 1;

export type IntegrationKind = 'loader' | 'adapter';

export function integrationError(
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

export function assertIntegrationIdentity(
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

export function assertCallable(
  value: unknown,
  method: string,
  kind: IntegrationKind,
  id: string,
): void {
  if (typeof value !== 'function') {
    throw integrationError(
      'INVALID_INTEGRATION',
      kind,
      `${kind} '${id}' must implement ${method}()`,
    );
  }
}

export function assertAdapterCapabilities(adapter: ModuleAdapter): void {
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

export function assertAdapter(adapter: unknown): asserts adapter is ModuleAdapter {
  assertIntegrationIdentity(adapter, 'adapter');
  const candidate = adapter as ModuleAdapter;

  assertCallable(candidate.instantiate, 'instantiate', 'adapter', candidate.id);
  assertAdapterCapabilities(candidate);
}

export function assertLoader(loader: unknown): asserts loader is ModuleLoader {
  assertIntegrationIdentity(loader, 'loader');
  const candidate = loader as ModuleLoader;

  assertCallable(candidate.load, 'load', 'loader', candidate.id);
}

export function assertId(id: string, kind: IntegrationKind): void {
  if (typeof id !== 'string' || !INTEGRATION_ID_PATTERN.test(id) || id.length > 160) {
    throw integrationError('INVALID_INTEGRATION', kind, `${kind} id is invalid`);
  }
}
