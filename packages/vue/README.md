# @federated-module-runtime/vue

Vue 3 DOM lifecycle adapter for Federated Module Runtime (FMR).

## Install

```sh
pnpm add @federated-module-runtime/vue vue
```

Vue is a peer dependency. The adapter supports Vue 3.5 and later within the Vue 3 major line.
The host supplies the Vue runtime explicitly. Pass the exact runtime instance used to compile and
create the module's components; this allows multiple Vue 3 versions to be registered without a
singleton share requirement. Give each adapter a distinct `id` when registering more than one.

## Module contract

A loaded Vue module exports `createFMRModule(context)`. The returned instance implements the normal
FMR lifecycle and provides `getRootComponent(context)`:

```ts
import * as VueRuntime from 'vue';
import { defineComponent, h, ref } from 'vue';
import type { RuntimeContext } from '@federated-module-runtime/contracts';
import type { VueModuleInstance } from '@federated-module-runtime/vue';

export function createFMRModule(): VueModuleInstance {
  return {
    initialize() {},
    dispose() {},
    configureApp(app, _context) {
      app.provide('catalog-label', 'Catalog');
    },
    getRootComponent(_context: RuntimeContext) {
      return defineComponent({
        name: 'CatalogModule',
        setup() {
          const count = ref(0);

          return () => h('button', { onClick: () => count.value++ }, `Count ${count.value}`);
        },
      });
    },
  };
}
```

Register `createVueModuleAdapter({ runtime: VueRuntime })` in the host's `ModuleAdapterRegistry`
and select the matching adapter ID in module manifests. For multiple Vue runtimes, create one
adapter per runtime with a distinct ID, for example `createVueModuleAdapter({ id: 'vue-3.5',
runtime: Vue35 })` and `createVueModuleAdapter({ id: 'vue-3.6', runtime: Vue36 })`.

## Lifecycle and publication

- `configureApp(app, context)`, when present, runs during mount preparation before the Vue app is
  mounted. It must be synchronous. `getRootComponent(context)` is then evaluated and must
  synchronously return a Vue component. Component setup and rendering occur when the adapter mounts
  the Vue app into a detached, adapter-owned container.
- Vue `onMounted` hooks may run while that container is detached, before FMR publishes it into the
  host target. This is the framework's native mount lifecycle occurring during FMR preparation; it
  does not change FMR's prepare/commit contract.
- A successful commit publishes the container with one synchronous DOM append or `replaceChild`
  operation. The previous generation remains published if preparation or commit validation fails.
- `abortMount()` unmounts an unpublished Vue app. `releaseMount()` unmounts a published or retired
  app and removes its container only when it remains owned by the original target.
- Vue `onUnmounted` hooks run as part of app teardown. Cleanup failures propagate to FMR's normal
  disposal reporting path.

The adapter owns its Vue app and wrapper container. Modules must not move that container or mount
another app into it.

## Browser integration tests

The workspace includes a Playwright fixture for Chromium, Firefox and WebKit. Run it with:

```sh
pnpm test:browser
```
