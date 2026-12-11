# @federated-module-runtime/svelte

Svelte 5 DOM lifecycle integration for FMR. The adapter mounts a compiled Svelte component into an
owned container and coordinates its publication and teardown as an FMR module generation.

## Install

```sh
pnpm add @federated-module-runtime/svelte svelte
```

Svelte is a peer dependency. The adapter supports Svelte `>=5.0.0 <6`.

## Module contract

A loaded module exports `createFMRModule(context)`. Its instance implements the FMR lifecycle and
provides `getComponent(context)`.

```ts
import * as SvelteRuntime from 'svelte';
import Catalog from './Catalog.svelte';
import type { SvelteModuleInstance } from '@federated-module-runtime/svelte';

export function createFMRModule(): SvelteModuleInstance {
  return {
    initialize() {},
    dispose() {},
    getComponent() {
      return Catalog;
    },
    getProps() {
      return { title: 'Catalog' };
    },
    getContext() {
      return new Map([['catalog-label', 'Catalog']]);
    },
  };
}
```

`getComponent(context)` returns a compiled Svelte 5 component. `getProps(context)` and
`getContext(context)` are optional synchronous providers. Props default to an empty object and
context defaults to an empty map. FMR passes a copy of the context map to the component.

## Register the adapter

Pass the Svelte runtime paired with the module's compiled components:

```ts
import * as SvelteRuntime from 'svelte';
import { createSvelteModuleAdapter } from '@federated-module-runtime/svelte';

adapters.register(createSvelteModuleAdapter({ runtime: SvelteRuntime }));
```

For multiple Svelte runtimes, register one adapter per runtime with a distinct ID and select the
matching ID in each manifest. Compile each module with the Svelte version supplied to its adapter.

## Mount lifecycle

1. `prepareMount()` reads the component, props and context, then calls Svelte `mount()` and
   `flushSync()` in a detached container.
2. Svelte `onMount` hooks and effects can run during preparation.
3. `commitMount()` appends the prepared container or replaces the previous generation's container in
   one DOM operation.
4. `abortMount()` and `releaseMount()` await Svelte `unmount()` with transitions disabled.

Svelte cleanup callbacks run during unmount. The adapter owns the component instance and wrapper
container; the module owns its component behavior and module resources.
