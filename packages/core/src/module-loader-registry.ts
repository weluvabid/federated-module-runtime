import type { ModuleId, ModuleLoader } from '@federated-module-runtime/contracts';
import { assertId, assertLoader, integrationError } from './integration-validation.js';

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
