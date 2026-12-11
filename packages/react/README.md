# FMR React adapter

Optional React DOM integration that translates a React component tree into the FMR lifecycle and
atomic mount contract. It does not own module acquisition, dependency resolution, lifecycle
orchestration, or replacement policy.

## Install

```sh
pnpm add @federated-module-runtime/react react react-dom
```

React and React DOM are peer dependencies. React 18 and 19 are supported.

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
import { createReactModuleAdapter } from '@federated-module-runtime/react';

adapters.register(createReactModuleAdapter());
```

The host owns artifact acquisition and registers this adapter with FMR's adapter registry. The
manifest selects the adapter with `adapter: { id: 'react-dom' }`.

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

This package has no runtime dependency beyond FMR contracts, React, and React DOM.
