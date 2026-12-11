# @federated-module-runtime/esm-loader

Native ECMAScript module acquisition for FMR. The loader maps an artifact identity to a module
specifier and returns the imported namespace to the selected adapter.

## Install

```sh
pnpm add @federated-module-runtime/esm-loader
```

## Register the loader

The host supplies the artifact resolver. A common setup reads an immutable specifier from the
manifest:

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

A module manifest selects the loader and supplies its specifier:

```ts
{
  loader: {
    id: 'native-esm',
    options: {
      specifier: 'https://cdn.example.test/catalog/1.2.0/entry.js'
    }
  }
}
```

The resolver can map artifact IDs to deployment metadata, import-map keys, content-addressed URLs,
Node `file:` URLs or other platform specifiers. Browser URLs should be absolute and follow the
host's CORS, CSP and import-map configuration.

## Acquisition behavior

- The resolver receives the selected manifest, operation ID, generation and `AbortSignal`.
- The loader checks cancellation before resolution, after resolution and after import.
- The default importer is native `import()`. `importModule` can provide a host-specific importer or
  a test implementation.
- Module evaluation and caching follow the JavaScript platform's module loader. Use immutable,
  versioned specifiers when a replacement needs a distinct artifact.
- The imported namespace becomes `LoadedModule.value`; the selected adapter creates the FMR module
  instance from it.

The host resolves artifacts against its release catalog and applies its artifact trust policy before
making a specifier executable. The manifest's `artifact.integrity` records the artifact digest used
by that policy.
