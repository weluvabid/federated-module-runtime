# @federated-module-runtime/react

React DOM lifecycle integration for FMR. The adapter turns a React tree into an FMR-managed mount
and uses React DOM to prepare, publish and release each module generation.

## Install

```sh
pnpm add @federated-module-runtime/react react react-dom
```

React and React DOM are peer dependencies. The adapter supports React 18 and 19.

## Module contract

A loaded module exports `createFMRModule(context)`. Its instance implements the FMR lifecycle and
returns a React node from `render(context)`.

```tsx
import { createElement } from 'react';
import type { RuntimeContext } from '@federated-module-runtime/contracts';
import type { ReactModuleInstance } from '@federated-module-runtime/react';

export function createFMRModule(_context: RuntimeContext): ReactModuleInstance {
  return {
    initialize() {},
    dispose() {},
    render() {
      return createElement('section', null, 'Catalog module');
    },
  };
}
```

The returned tree can use React components, hooks, context providers and React DOM features. Keep
render functions pure. React effects can run during preparation, while the adapter-owned container
is detached.

## Register the adapter

Pass `createRoot` and `flushSync` from the same React DOM installation used by the module:

```tsx
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { createReactModuleAdapter } from '@federated-module-runtime/react';

adapters.register(
  createReactModuleAdapter<ReactNode>({
    runtime: {
      createRoot(container) {
        const root = createRoot(container);

        return {
          render(children: ReactNode) {
            root.render(children);
          },
          unmount() {
            root.unmount();
          },
        };
      },
      flushSync,
    },
  }),
);
```

The module and adapter use the same application-owned React dependency graph. When multiple React
versions coexist, register one adapter per application with a distinct ID, such as `react-dom-18`
and `react-dom-19`, and select the matching ID in each manifest.

## Mount lifecycle

1. `prepareMount()` creates a detached container and renders the module tree synchronously through
   `flushSync()`.
2. `commitMount()` appends the prepared container or replaces the previous generation's container in
   one DOM operation.
3. After a successful replacement, FMR retires the previous generation and the adapter unmounts its
   React root.
4. `abortMount()` unmounts an unpublished root. `releaseMount()` unmounts a published or retired
   root and releases its container.

The adapter owns the React root and its container. The module owns its component behavior and module
resources.
