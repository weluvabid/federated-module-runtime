# @federated-module-runtime/ember

Ember Application DOM lifecycle adapter for Federated Module Runtime (FMR).

## Install

```sh
pnpm add @federated-module-runtime/ember
```

The host must provide Ember's run-loop function. Import `run` from `@ember/runloop` in an Ember
application and pass it to the adapter:

```ts
import { run } from '@ember/runloop';
import { createEmberModuleAdapter } from '@federated-module-runtime/ember';

adapters.register(createEmberModuleAdapter({ run }));
// Use a distinct ID for each independently owned Ember integration.
// adapters.register(createEmberModuleAdapter({ id: 'ember-app-b', run }));
```

The adapter uses structural public API contracts and does not bundle an Ember runtime. Each adapter
uses the run-loop bridge and ID supplied by its host integration. Use a distinct ID for each
independently owned Ember integration; the Application supplied by each module must belong to that
integration's Ember runtime.

## Module contract

A loaded module exports `createFMRModule(context)`. The returned instance implements the ordinary
FMR lifecycle and provides an isolated Ember Application:

```ts
import App from './app';
import type { EmberModuleInstance } from '@federated-module-runtime/ember';

export function createFMRModule(): EmberModuleInstance {
  const application = App.create({ autoboot: false });

  return {
    initialize() {},
    dispose() {},
    getApplication() {
      return application;
    },
    getURL() {
      return '/catalog';
    },
  };
}
```

`getApplication(context)` must synchronously return an Ember Application created with
`autoboot: false`. Create a fresh Application object for each FMR module generation.
`getURL(context)` is optional and defaults to `/`. The adapter passes
`location: 'none'` and its own detached `rootElement` to Ember's public `Application.visit()` API;
modules cannot override either setting.

The adapter owns the Application and the `ApplicationInstance` returned by `visit()`. It destroys
the instance first and then the Application inside the supplied Ember run loop. Module `dispose()`
remains available for module-owned resources and must not destroy those adapter-owned objects.

## Lifecycle and publication

- `prepareMount()` creates a detached wrapper and awaits `Application.visit(url, { location:
'none', rootElement })`. Ember resolves `visit()` after the initial routing and rendering work.
- Application initializers, route hooks and rendering run during FMR preparation, while the root is
  detached. This is Ember's native boot lifecycle; FMR still controls when the prepared root is
  published.
- Ember's application is required to have `autoboot: false`, preventing an implicit mount outside
  FMR's publication boundary.
- A successful FMR commit publishes the prepared wrapper with one synchronous DOM append or
  `replaceChild` operation. The previous generation remains published if preparation or commit
  validation fails.
- `abortMount()` and `releaseMount()` destroy the `ApplicationInstance` and its Application inside
  the Ember run loop. Cleanup is retryable: if one destruction step fails, completed steps are not
  repeated on retry.
- The adapter rejects non-HTML targets, invalid application objects, asynchronous URL providers,
  cross-target replacement and externally moved roots.

The adapter does not own artifact loading, routing policy, application initializers, or module
lifecycle orchestration. It translates Ember's application boot and destruction primitives into
the existing FMR mount contract.

## Browser integration fixture

The Playwright fixture exercises the adapter and FMR replacement/cleanup contract through a
structural `Application.visit()` test double. It does not claim to be a separately built Ember CLI
application; Ember applications are built with their own resolver, template compiler and app
configuration, which remain owned by the consuming Ember project.
