# @federated-module-runtime/svelte

Svelte 5 DOM lifecycle adapter for Federated Module Runtime (FMR).

## Install

```sh
pnpm add @federated-module-runtime/svelte svelte
```

Svelte is a peer dependency. The adapter supports Svelte 5 within the Svelte 5 major line.
The host supplies the Svelte runtime explicitly. Pass the exact runtime instance used to compile the
module's components; this allows multiple Svelte 5 versions to be registered independently. Give
each adapter a distinct `id` when registering more than one.

## Module contract

A loaded Svelte module exports `createFMRModule(context)`. The returned instance implements the
normal FMR lifecycle and provides `getComponent(context)`:

```ts
import type { SvelteModuleInstance } from '@federated-module-runtime/svelte';
import * as SvelteRuntime from 'svelte';
import Catalog from './Catalog.svelte';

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

`getComponent(context)` must synchronously return a compiled Svelte 5 component. `getProps(context)`
and `getContext(context)` are optional synchronous providers. Props default to an empty object and
context defaults to an empty map. The context map is copied before it is passed to Svelte, keeping
the module's source map isolated from component mutations.

Register `createSvelteModuleAdapter({ runtime: SvelteRuntime })` in the host's
`ModuleAdapterRegistry` and select the matching adapter ID in module manifests. For multiple Svelte
runtimes, create one adapter per runtime with a distinct ID, for example
`createSvelteModuleAdapter({ id: 'svelte-5.0', runtime: Svelte50 })` and
`createSvelteModuleAdapter({ id: 'svelte-5.1', runtime: Svelte51 })`.

## Lifecycle and publication

- FMR calls `getComponent`, `getProps` and `getContext` during mount preparation. These methods must
  be synchronous. A returned promise is rejected rather than silently treated as a component,
  props object or context map.
- The adapter creates an adapter-owned detached container, calls Svelte 5 `mount()` and
  `flushSync()` to complete the initial render before publication. Svelte `onMount` hooks and
  effects may therefore run while the container is detached, during FMR preparation. This is the
  framework's native lifecycle timing; it does not change FMR's prepare/commit contract.
- Initial publication appends the prepared container. Replacement uses one synchronous DOM
  `replaceChild` operation, leaving the previous generation published if preparation or commit
  validation fails.
- `abortMount()` and `releaseMount()` await Svelte's `unmount()` with transitions disabled. This
  keeps FMR teardown deterministic and avoids allowing an outro transition to retain a retired
  generation after replacement.
- Svelte `onMount` cleanup callbacks and `onDestroy` hooks run during unmount. Cleanup failures
  propagate through FMR's normal disposal reporting path.
- The adapter owns its component instance and wrapper container. Modules must not move that
  container or mount another component into it.

## Browser integration tests

The workspace includes a Playwright fixture for Chromium, Firefox and WebKit. Run it with:

```sh
pnpm test:browser
```
