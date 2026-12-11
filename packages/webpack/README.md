# FMR Webpack Module Federation loader

Optional delivery integration for Webpack 5 Module Federation remote containers. The host owns
remote script acquisition and provides the Webpack share scope; this package performs the
container `init()` / `get()` protocol and returns the exposed module exports to FMR.

It does not resolve FMR dependencies, instantiate modules, coordinate lifecycle, mount UI, or
replace generations. Those responsibilities remain with FMR core and the selected adapter.

## Install

```sh
pnpm add @federated-module-runtime/webpack
```

## Host setup

The host resolves an artifact to an already-acquired remote container and its exposed module:

```ts
import {
  createWebpackModuleLoader,
  type WebpackRemoteContainer,
} from '@federated-module-runtime/webpack';

const webpackLoader = createWebpackModuleLoader({
  resolve({ manifest }) {
    const scope = manifest.loader.options?.['scope'];
    const exposedModule = manifest.loader.options?.['exposedModule'];

    if (typeof scope !== 'string' || typeof exposedModule !== 'string') {
      throw new TypeError(`Module '${manifest.id}' has incomplete remote metadata`);
    }

    const container = (window as unknown as Record<string, WebpackRemoteContainer>)[scope];

    if (!container) {
      throw new Error(`Remote container '${scope}' is not available`);
    }

    return {
      container,
      exposedModule,
      shareScope: __webpack_share_scopes__.default,
    };
  },
  initializeSharing() {
    return __webpack_init_sharing__('default');
  },
});

loaders.register(webpackLoader);
```

`__webpack_share_scopes__` and `__webpack_init_sharing__` are provided by a Webpack-built host
runtime; they are not globals supplied by this package. A non-Webpack host can provide a compatible
share-scope object and omit `initializeSharing` when it has no host-side shared dependencies.

The host is responsible for loading the remote entry script and making its container available
before FMR invokes the loader. The container must implement the Webpack 5 `init(shareScope)` and
`get(exposedModule)` protocol.

## Initialization and concurrency

- Host share-scope initialization is performed before remote container initialization.
- Concurrent loads using the same share-scope object share one in-flight host initialization.
  Later operations may call the host initializer again; Webpack's initializer is idempotent.
- A remote container is initialized once and remains bound to the exact share-scope object used
  for initialization. Concurrent loads share the in-flight initialization; rejected initialization
  is evicted so a later load can retry. Reusing that container with a different share scope is
  rejected, matching the Webpack container protocol.
- Each load still calls `container.get(exposedModule)` and invokes the returned factory.
- The returned exports object becomes `LoadedModule.value`; adapters interpret it.
- The resolver receives the FMR `LoadRequest` and `AbortSignal`.
- Cancellation is checked before resolution and after each asynchronous boundary. The Webpack
  container protocol cannot be forcibly cancelled once initialization or acquisition has started;
  a cancelled operation is prevented from publishing its exports to FMR.

The host owns remote URL policy, script loading, CSP/CORS configuration, remote trust and the
lifetime of the global container. Use immutable/versioned remote artifacts when replacement must
acquire a distinct build.

This package has no runtime dependency beyond `@federated-module-runtime/contracts`. Webpack is a
host/build-time concern and is not bundled into the integration package.
