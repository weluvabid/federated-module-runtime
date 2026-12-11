import type { ModuleAdapter, ModuleId } from '@federated-module-runtime/contracts';
import { assertAdapter, assertId, integrationError } from './integration-validation.js';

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
