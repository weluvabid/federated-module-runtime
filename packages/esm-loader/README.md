# FMR native ESM loader

Optional delivery integration that resolves an FMR artifact to a native ECMAScript module specifier
and acquires its module namespace through the platform's `import()` implementation.

It does not load dependencies, instantiate modules, coordinate lifecycle, mount UI, or replace
generations. Those responsibilities remain with FMR core and the selected adapter.

## Install

```sh
pnpm add @federated-module-runtime/esm-loader
```

## Host setup

The host owns artifact resolution. A common pattern is to store a versioned, immutable ESM URL in
the manifest loader options:

```ts
import { createESMModuleLoader } from '@federated-module-runtime/esm-loader';

const esmLoader = createESMModuleLoader({
  resolve({ manifest }) {
    const specifier = manifest.loader.options?.['specifier'];

    if (typeof specifier !== 'string') {
      throw new TypeError(`module '${manifest.id}' has no ESM specifier`);
    }

    return specifier;
  },
});

loaders.register(esmLoader);
```

A manifest can then select the integration:

```ts
{
  loader: {
    id: 'native-esm',
    options: {
      specifier: 'https://cdn.example.test/catalog/build-7/entry.js'
    }
  }
}
```

The resolver may instead use a deployment manifest, import-map key, content-addressed artifact
catalog, Node `file:` URL, or another host-specific source. In browsers, the resolved module graph
is subject to native CORS, CSP and import-map rules. Browser URL resolution should normally
return an absolute URL. The loader accepts either a string specifier or a `URL` object.

## Acquisition and cancellation

- The resolver receives the complete `LoadRequest`, including artifact identity, operation ID and
  generation, plus the operation `AbortSignal` so asynchronous host resolution can cancel its own
  work.
- The loader checks the `AbortSignal` before resolution, after resolution and after import.
- If cancellation happens while `import()` is pending, the loader waits for the platform import to
  settle and then refuses to publish the resulting namespace to FMR.
- Native `import()` cannot be forcibly cancelled. Module evaluation and its top-level side effects
  may already have happened before cancellation is observed.
- The default importer is native `import()`. `importModule` can be supplied for tests or a
  host-specific platform bridge; it must resolve to a module namespace object.
- Module caching is delegated to the JavaScript platform. The loader does not maintain a second
  cache or promise registry. Use immutable, versioned specifiers when a replacement must acquire a
  distinct artifact; changing an artifact ID while reusing a cached specifier does not force the
  platform to evaluate the module again.

The imported namespace is returned as `LoadedModule.value`. The selected adapter interprets it; the
DOM adapter, for example, expects an exported `createFMRModule(context)` factory.

## Integrity and trust boundary

This integration delegates acquisition to native `import()` and does **not** independently verify
`ArtifactIdentity.integrity`. Native dynamic import does not expose the fetched module bytes to this
loader for an independent Subresource Integrity check. The host's resolver and deployment pipeline
must provide the required artifact trust guarantees. If byte-level integrity verification is
required before execution, use a loader/acquisition pipeline designed to verify bytes before they
are executable; do not treat a separate fetch-then-import as proof of integrity because it creates a
time-of-check/time-of-use gap and does not automatically cover transitive imports.

This package has no runtime dependency beyond `@federated-module-runtime/contracts`. It uses the
platform module loader rather than implementing a module cache, parser, bundler or dependency graph.
