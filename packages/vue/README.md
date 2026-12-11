# @federated-module-runtime/vue

Vue 3 DOM lifecycle integration for FMR. Each module generation receives its own Vue application,
and the adapter coordinates its preparation, publication and teardown.

## Install

```sh
pnpm add @federated-module-runtime/vue vue
```

Vue is a peer dependency. The adapter supports Vue `>=3.4.0 <4`.

## Module contract

A loaded module exports `createFMRModule(context)`. Its instance implements the FMR lifecycle and
provides `getRootComponent(context)`.

```ts
import * as VueRuntime from 'vue';
import { defineComponent, h, ref } from 'vue';
import type { RuntimeContext } from '@federated-module-runtime/contracts';
import type { VueModuleInstance } from '@federated-module-runtime/vue';

export function createFMRModule(): VueModuleInstance {
  return {
    initialize() {},
    dispose() {},
    configureApp(app) {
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

`configureApp(app, context)` is optional and configures the generation's Vue app with plugins,
providers or app-level settings. `getRootComponent(context)` returns the root component
synchronously.

## Register the adapter

Pass the Vue runtime used by the module's components:

```ts
import * as VueRuntime from 'vue';
import { createVueModuleAdapter } from '@federated-module-runtime/vue';

adapters.register(createVueModuleAdapter({ runtime: VueRuntime }));
```

For multiple Vue runtimes, create one adapter per runtime with a distinct ID:

```ts
adapters.register(createVueModuleAdapter({ id: 'vue-3.4', runtime: Vue34 }));
adapters.register(createVueModuleAdapter({ id: 'vue-3.5', runtime: Vue35 }));
```

Select the matching adapter ID in each module manifest. Each adapter and its module components use
the same Vue runtime dependency graph.

## Mount lifecycle

1. `prepareMount()` creates a Vue app, applies `configureApp()` and mounts it into a detached
   container.
2. Vue component setup and `onMounted` hooks run during preparation.
3. `commitMount()` publishes the container with one synchronous DOM append or `replaceChild()`
   operation.
4. `abortMount()` unmounts an unpublished app. `releaseMount()` unmounts a published or retired app
   and releases its container.

The adapter owns the Vue app and wrapper container. The module owns its component behavior and
module resources.
