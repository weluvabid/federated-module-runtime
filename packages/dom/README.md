# @federated-module-runtime/dom

A framework-neutral browser adapter for modules that expose a DOM root element. FMR owns the module
lifecycle while this adapter owns the root element and its publication into a host target.

## Install

```sh
pnpm add @federated-module-runtime/dom
```

## Module contract

The loaded module namespace exports `createFMRModule(context)`. The returned instance implements the
standard FMR lifecycle and provides `getMountElement(context)`, which returns a detached `Element`
for the current generation.

```ts
import type { RuntimeContext } from '@federated-module-runtime/contracts';
import type { DOMModuleInstance } from '@federated-module-runtime/dom';

export function createFMRModule(_context: RuntimeContext): DOMModuleInstance {
  const root = document.createElement('section');
  root.textContent = 'Catalog';

  return {
    initialize() {},
    getMountElement() {
      return root;
    },
    dispose() {
      // Release module-owned subscriptions and resources.
    },
  };
}
```

## Host setup

```ts
import {
  FMRRuntime,
  ModuleAdapterRegistry,
  ModuleLoaderRegistry,
} from '@federated-module-runtime/core';
import { createDOMModuleAdapter } from '@federated-module-runtime/dom';

const adapters = new ModuleAdapterRegistry();
adapters.register(createDOMModuleAdapter());

const runtime = new FMRRuntime({ runtimeId: 'browser-shell', loaders, adapters });

await runtime.activate(plan, {
  mountTargets: new Map([
    ['commerce.catalog', { id: 'catalog-slot', value: document.querySelector('#catalog')! }],
  ]),
});
```

The adapter ID is `browser-dom`; manifests select it with `adapter: { id: 'browser-dom' }`.

## Mount ownership and replacement

- The mount target is an `Element`. The adapter appends the module root as a direct child and
  preserves other host children.
- The root must be detached and belong to the same `Document` as its target.
- Each root has one adapter owner at a time.
- The adapter advertises `atomicReplacement`. It publishes a replacement with one synchronous
  `replaceChild()` operation and returns the exact previous mount handle for retirement.
- `abortMount()` releases an unpublished prepared root. `releaseMount()` releases a published or
  retired root from its original target.
- The adapter validates root ownership before abort and release, keeping host-owned DOM outside its
  lifecycle.

The adapter ID, ownership rules and replacement contract are described in [FMR
architecture](../../docs/architecture.md).
