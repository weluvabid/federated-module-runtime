import type { LoadRequest, LoadedModule, ModuleLoader } from '@federated-module-runtime/contracts';

export type ESMModuleSpecifier = string | URL;

export interface ESMModuleLoaderOptions {
  /**
   * Resolve one immutable artifact identity to a native ESM specifier.
   * Browser URLs should be absolute; Node may also use package or file specifiers.
   */
  readonly resolve: (
    request: LoadRequest,
    signal: AbortSignal,
  ) => ESMModuleSpecifier | Promise<ESMModuleSpecifier>;
  /**
   * Override native import() for hosts with a platform-specific acquisition mechanism or tests.
   * The default is the JavaScript platform's native dynamic import().
   */
  readonly importModule?: (specifier: string) => Promise<unknown>;
}

function normalizeSpecifier(value: unknown): string {
  let specifier: string;

  if (typeof value === 'string') {
    specifier = value;
  } else if (
    typeof value === 'object' &&
    value !== null &&
    'href' in value &&
    typeof value.href === 'string'
  ) {
    specifier = value.href;
  } else {
    throw new TypeError('ESM resolver must return a non-empty string or URL');
  }

  if (specifier.trim().length === 0) {
    throw new TypeError('ESM resolver must return a non-empty module specifier');
  }

  return specifier;
}

function throwIfAborted(signal: AbortSignal): void {
  signal.throwIfAborted();
}

async function nativeImport(specifier: string): Promise<unknown> {
  return import(specifier);
}

/**
 * Creates a loader backed by the platform's native ECMAScript module loader.
 *
 * FMR owns lifecycle and dependency coordination; this integration owns only the mapping from
 * immutable artifact identity to a native ESM specifier and acquisition of its namespace.
 */
export function createESMModuleLoader(options: ESMModuleLoaderOptions): ModuleLoader {
  if (typeof options !== 'object' || options === null || typeof options.resolve !== 'function') {
    throw new TypeError('ESM module loader requires a resolve(request) function');
  }

  if (options.importModule !== undefined && typeof options.importModule !== 'function') {
    throw new TypeError('ESM module loader importModule must be a function');
  }

  const importModule = options.importModule ?? nativeImport;

  return Object.freeze({
    id: 'native-esm',
    contractVersion: 1,

    async load(request: LoadRequest, signal: AbortSignal): Promise<LoadedModule> {
      throwIfAborted(signal);

      let resolved: ESMModuleSpecifier;

      try {
        resolved = await options.resolve(request, signal);
      } catch (error) {
        throwIfAborted(signal);
        throw error;
      }

      throwIfAborted(signal);
      const specifier = normalizeSpecifier(resolved);

      let namespace: unknown;

      try {
        namespace = await importModule(specifier);
      } catch (error) {
        throwIfAborted(signal);
        throw error;
      }

      // import() cannot be cancelled after evaluation starts. If cancellation wins while the
      // platform is acquiring the module, do not publish its namespace to the runtime.
      throwIfAborted(signal);

      if (typeof namespace !== 'object' || namespace === null || Array.isArray(namespace)) {
        throw new TypeError('native ESM import must resolve to a module namespace object');
      }

      return Object.freeze({
        manifest: request.manifest,
        value: namespace,
      });
    },
  });
}
