# @federated-module-runtime/webpack

Webpack 5 Module Federation remote-container integration for FMR. The loader runs the container
`init()` and `get()` protocol and returns the exposed module exports to the selected adapter.

## Install

```sh
pnpm add @federated-module-runtime/webpack
```

Webpack is a host build-time dependency. The consuming host acquires the remote entry and provides
the initialized Webpack runtime share-scope interface.

## Register the loader

The resolver connects an FMR manifest to a remote container and exposed module:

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

`__webpack_share_scopes__` and `__webpack_init_sharing__` come from the Webpack-built host runtime.
Hosts can provide a compatible share-scope object directly and omit `initializeSharing` when
Webpack-managed shared dependencies are not required.

The host loads the remote entry script and makes its container available before FMR invokes the
loader. The manifest selects the loader with `loader.id: 'webpack-mf'` and supplies `scope` and
`exposedModule` in its options.

## Container lifecycle

- Host share-scope initialization runs before remote container initialization.
- Concurrent operations share in-flight share-scope and container initialization.
- A container remains bound to the share-scope object used for its initialization.
- Each load invokes `container.get(exposedModule)` and the returned factory.
- The factory exports become `LoadedModule.value`, which the selected adapter interprets.
- The resolver receives the FMR load request and cancellation signal.

The host owns remote URL policy, script loading, CSP/CORS configuration, remote trust and the global
container lifetime. Publish immutable remote artifacts when a replacement must acquire a distinct
build.
