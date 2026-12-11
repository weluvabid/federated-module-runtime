import type { LoadRequest, LoadedModule, ModuleLoader } from '@federated-module-runtime/contracts';

export interface WebpackRemoteContainer {
  init(shareScope: object): void | Promise<void>;
  get(exposedModule: string): (() => unknown) | Promise<() => unknown>;
}

export interface WebpackRemoteModule {
  readonly container: WebpackRemoteContainer;
  readonly exposedModule: string;
  readonly shareScope: object;
}

export interface WebpackModuleLoaderOptions {
  /**
   * Resolve an FMR artifact to a Webpack 5 remote container and exposed module.
   * The host supplies the share scope from its Webpack runtime.
   */
  readonly resolve: (
    request: LoadRequest,
    signal: AbortSignal,
  ) => WebpackRemoteModule | Promise<WebpackRemoteModule>;
  /**
   * Initialize the host's named share scope before initializing the remote container.
   * Typically delegates to __webpack_init_sharing__('default').
   */
  readonly initializeSharing?: (shareScope: object) => void | Promise<void>;
}

interface ContainerInitialization {
  readonly shareScope: object;
  readonly promise: Promise<void>;
}

const containerInitializations = new WeakMap<object, ContainerInitialization>();
const shareScopeInitializations = new WeakMap<object, Promise<void>>();

function throwIfAborted(signal: AbortSignal): void {
  signal.throwIfAborted();
}

function assertRemoteModule(value: unknown): asserts value is WebpackRemoteModule {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('Webpack resolver must return a remote container descriptor');
  }

  const remote = value as Record<string, unknown>;

  if (
    typeof remote['container'] !== 'object' ||
    remote['container'] === null ||
    Array.isArray(remote['container'])
  ) {
    throw new TypeError('Webpack remote descriptor must contain a container object');
  }

  const container = remote['container'] as Record<string, unknown>;

  if (typeof container['init'] !== 'function' || typeof container['get'] !== 'function') {
    throw new TypeError('Webpack remote container must implement init() and get()');
  }

  if (typeof remote['exposedModule'] !== 'string' || remote['exposedModule'].trim().length === 0) {
    throw new TypeError('Webpack remote descriptor must contain a non-empty exposedModule');
  }

  if (
    typeof remote['shareScope'] !== 'object' ||
    remote['shareScope'] === null ||
    Array.isArray(remote['shareScope'])
  ) {
    throw new TypeError('Webpack remote descriptor must contain a shareScope object');
  }
}

async function initializeShareScope(
  shareScope: object,
  initializeSharing: WebpackModuleLoaderOptions['initializeSharing'],
): Promise<void> {
  if (!initializeSharing) {
    return;
  }

  const existing = shareScopeInitializations.get(shareScope);

  if (existing) {
    await existing;

    return;
  }

  const initialization = Promise.resolve().then(() => initializeSharing(shareScope));

  shareScopeInitializations.set(shareScope, initialization);

  try {
    await initialization;
  } finally {
    if (shareScopeInitializations.get(shareScope) === initialization) {
      shareScopeInitializations.delete(shareScope);
    }
  }
}

async function initializeContainer(
  container: WebpackRemoteContainer,
  shareScope: object,
): Promise<void> {
  const existing = containerInitializations.get(container);

  if (existing) {
    if (existing.shareScope !== shareScope) {
      throw new TypeError(
        'Webpack remote container is already initialized with a different share scope',
      );
    }

    await existing.promise;

    return;
  }

  const initialization: ContainerInitialization = {
    shareScope,
    promise: Promise.resolve().then(() => container.init(shareScope)),
  };

  containerInitializations.set(container, initialization);

  try {
    await initialization.promise;
  } catch (error) {
    if (containerInitializations.get(container) === initialization) {
      containerInitializations.delete(container);
    }

    throw error;
  }
}

/**
 * Creates a loader for Webpack 5 Module Federation remote containers.
 *
 * The host owns script/remote acquisition and provides its Webpack share scope. This integration
 * performs the container init/get protocol and returns the exposed module exports to FMR.
 */
export function createWebpackModuleLoader(options: WebpackModuleLoaderOptions): ModuleLoader {
  if (typeof options !== 'object' || options === null || typeof options.resolve !== 'function') {
    throw new TypeError('Webpack module loader requires a resolve(request) function');
  }

  if (options.initializeSharing !== undefined && typeof options.initializeSharing !== 'function') {
    throw new TypeError('Webpack module loader initializeSharing must be a function');
  }

  return Object.freeze({
    id: 'webpack-mf',
    contractVersion: 1,

    async load(request: LoadRequest, signal: AbortSignal): Promise<LoadedModule> {
      throwIfAborted(signal);

      let remote: WebpackRemoteModule;

      try {
        remote = await options.resolve(request, signal);
      } catch (error) {
        throwIfAborted(signal);
        throw error;
      }

      throwIfAborted(signal);
      assertRemoteModule(remote);

      try {
        await initializeShareScope(remote.shareScope, options.initializeSharing);
      } catch (error) {
        throwIfAborted(signal);
        throw error;
      }

      throwIfAborted(signal);

      try {
        await initializeContainer(remote.container, remote.shareScope);
      } catch (error) {
        throwIfAborted(signal);
        throw error;
      }

      throwIfAborted(signal);

      let factory: unknown;

      try {
        factory = await remote.container.get(remote.exposedModule);
      } catch (error) {
        throwIfAborted(signal);
        throw error;
      }

      throwIfAborted(signal);

      if (typeof factory !== 'function') {
        throw new TypeError(
          `Webpack remote '${remote.exposedModule}' did not return a module factory`,
        );
      }

      const namespace: unknown = (factory as () => unknown)();

      if (typeof namespace !== 'object' || namespace === null || Array.isArray(namespace)) {
        throw new TypeError(
          `Webpack remote '${remote.exposedModule}' factory must return an exports object`,
        );
      }

      throwIfAborted(signal);

      return Object.freeze({
        manifest: request.manifest,
        value: namespace,
      });
    },
  });
}
