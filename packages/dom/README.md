# FMR DOM integration

Framework-neutral browser DOM adapter for Federated Module Runtime. It provides a small integration
boundary for modules that expose a DOM root element. It does not depend on React, Vue, Angular,
Svelte, or any other UI framework.

## Install

```sh
pnpm add @federated-module-runtime/dom
```

## Module contract

The loaded module namespace must export `createFMRModule(context)`. The factory returns a normal FMR
lifecycle instance plus `getMountElement(context)`, which returns one detached `Element` owned by
that module generation.

```ts
import type { DOMModuleInstance } from '@federated-module-runtime/dom';
import type { RuntimeContext } from '@federated-module-runtime/contracts';

export function createFMRModule(_context: RuntimeContext): DOMModuleInstance {
  const root = document.createElement('section');
  root.textContent = 'Catalog';

  return {
    initialize() {},
    getMountElement(_context) {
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
import { FMRRuntime, ModuleAdapterRegistry } from '@federated-module-runtime/core';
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

## Mount and replacement semantics

- A mount target is an `Element`. The adapter appends the module's root element as a direct child;
  unrelated host children are not replaced or cleared.
- `getMountElement()` must return a detached element belonging to the same `ownerDocument` as the
  target. An element cannot be mounted by two FMR generations at once.
- The adapter advertises `atomicReplacement: true`. Replacement uses the DOM's synchronous
  `replaceChild()` operation, so the old root remains in place if validation or the DOM operation
  fails, and the new root replaces it in one DOM mutation.
- The adapter returns the exact previous FMR mount handle as the retired handle. FMR releases the
  detached old root only after ownership has transferred.
- `releaseMount()` removes the root only if it is still a child of its original target. If external
  code moved it elsewhere, release fails rather than removing a node from a parent the adapter does
  not own. Restore it or detach it before retrying cleanup.
- `abortMount()` is idempotent and does not publish or remove host content.

The adapter uses only browser DOM APIs and FMR contracts. It has no runtime dependencies beyond the
contracts package.

## Real-browser integration tests

The workspace includes a Playwright harness that exercises the adapter against native browser DOM
implementations in Chromium, Firefox and WebKit. It covers custom-element connection callbacks,
`MutationObserver` records, detached mount targets, serialized concurrent replacements, and
recovery when external code moves an owned root.

Install the workspace dependencies and browser binaries once:

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium firefox webkit
```

Run the browser integration suite:

```sh
pnpm test:browser
```

The browser harness is test-only. Playwright and its browser binaries are not runtime dependencies
of `@federated-module-runtime/dom` or `@federated-module-runtime/core`.
