import type {
  ModuleAdapter,
  ModuleLoader,
  ModuleManifest,
} from '@federated-module-runtime/contracts';
import type { ModuleAdapterRegistry } from './module-adapter-registry.js';
import type { ModuleLoaderRegistry } from './module-loader-registry.js';

export { ModuleAdapterRegistry } from './module-adapter-registry.js';
export { ModuleLoaderRegistry } from './module-loader-registry.js';
export { instantiateModule } from './module-adapter.js';
export { loadModule } from './module-loader.js';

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
