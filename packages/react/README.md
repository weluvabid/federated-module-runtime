# FMR React adapter

Optional React DOM integration that translates a React component tree into the FMR lifecycle and
atomic mount contract. It does not own module acquisition, dependency resolution, lifecycle
orchestration, or replacement policy.

## Install

```sh
pnpm add @federated-module-runtime/react react react-dom
```

React and React DOM are peer dependencies. React 18 and 19 are supported.

The adapter does not import a host-global React runtime. The application that owns a React
module must pass the `createRoot` and `flushSync` functions from that application's matching
`react-dom` installation. This lets independently built applications bundle different React
versions without forcing them through one host singleton.

## Module contract

A loaded module namespace exports `createFMRModule(context)`. The factory returns the standard FMR
lifecycle hooks and a synchronous `render(context)` method:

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

The module may use ordinary React components, hooks, context providers, and React DOM features in
the returned tree. Keep component render functions pure. Effects can run while the adapter prepares
the detached React root, before that root is published into the host target.

## Host setup

```ts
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

The application bundle owns its React dependency graph and creates its adapter with the matching
renderer. If multiple React versions coexist, register one adapter per application with a distinct
ID (for example `react-dom-18` and `react-dom-19`), and select that ID in the corresponding
manifest. The FMR host does not impose a React singleton.

## Mounting and replacement

- The adapter creates a React root in a detached container during `prepareMount`.
- React renders synchronously into that detached container before publication.
- Initial publication appends the prepared container to the target.
- Replacement uses one synchronous DOM `replaceChild` operation, then FMR disposes the retired
  generation and the adapter unmounts its React root.
- Shutdown unmounts React and releases the owned container.
- Failed preparation leaves the host's published root untouched. Failed commit leaves the previous
  mount active and the prepared root available for FMR's abort path.

The adapter owns only containers it creates. It rejects cross-target replacement, externally moved
roots, invalid handles, and malformed module instances. The module factory and React component
effects remain module-owned behavior; the host should account for that during staging.

The adapter implementation has no framework runtime import. Its renderer is injected by the
application bundle, ensuring the adapter and module use the same React/React DOM dependency graph.
