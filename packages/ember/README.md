# @federated-module-runtime/ember

Ember Application lifecycle integration for FMR. The adapter boots an isolated Ember Application
into a detached root, publishes that root through the FMR mount lifecycle and destroys the
application during generation cleanup.

## Install

```sh
pnpm add @federated-module-runtime/ember
```

The consuming Ember application supplies `ember-source` (`>=3.28.0 <8`) and its run-loop function.

## Register the adapter

Import `run` from `@ember/runloop` and pass it to the adapter:

```ts
import { run } from '@ember/runloop';
import { createEmberModuleAdapter } from '@federated-module-runtime/ember';

adapters.register(createEmberModuleAdapter({ run }));
```

Register a distinct adapter ID for each independently owned Ember runtime integration.

## Module contract

A loaded module exports `createFMRModule(context)`. Its instance implements the FMR lifecycle and
provides an isolated Ember Application:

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

`getApplication(context)` returns an Ember Application created with `autoboot: false`. Create a
fresh Application for each FMR module generation. `getURL(context)` is optional and defaults to `/`.

## Mount lifecycle

1. `prepareMount()` creates a detached wrapper and awaits `Application.visit()` with `location:
'none'` and the adapter-owned root element.
2. Ember initializers, route hooks and rendering run during preparation.
3. `commitMount()` publishes the prepared wrapper with one synchronous DOM append or
   `replaceChild()` operation.
4. `abortMount()` and `releaseMount()` destroy the `ApplicationInstance` and its Application inside
   the supplied Ember run loop.

The adapter owns the Application, ApplicationInstance and wrapper container. Module `dispose()`
releases module-owned resources. Application destruction remains with the adapter.
