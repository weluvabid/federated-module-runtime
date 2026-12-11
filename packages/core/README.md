# @federated-module-runtime/core

The FMR coordination runtime. Core owns module registration, dependency and capability resolution,
integration lookup, generation lifecycle, replacement and diagnostics.

See [FMR architecture](../../docs/architecture.md) for the full system model and design decisions.

## Install

```sh
pnpm add @federated-module-runtime/core
```

## Main APIs

| API                      | Responsibility                                                                   |
| ------------------------ | -------------------------------------------------------------------------------- |
| `ModuleRegistry`         | Validates and stores versioned module manifests                                  |
| `createResolutionPlan()` | Resolves module requests against a registry snapshot and policy                  |
| `ModuleLoaderRegistry`   | Registers artifact acquisition integrations                                      |
| `ModuleAdapterRegistry`  | Registers framework lifecycle integrations                                       |
| `FMRRuntime`             | Activates, mounts, updates, replaces, disposes and shuts down module generations |

## Planning

Given a `ModuleManifest`, register it, capture a snapshot and create a plan:

```ts
import { createResolutionPlan, ModuleRegistry } from '@federated-module-runtime/core';

const registry = new ModuleRegistry({ id: 'web-shell' });
registry.register(catalogManifest);

const plan = createResolutionPlan(
  registry.snapshot(),
  [
    {
      moduleId: 'commerce.catalog',
      version: {
        lower: { version: { major: 1, minor: 0, patch: 0 }, inclusive: true },
        upper: { version: { major: 2, minor: 0, patch: 0 }, inclusive: false },
      },
    },
  ],
  { revision: 'web-shell-policy-1' },
);
```

The planner selects one compatible version per module ID, resolves module and capability
dependencies, orders modules dependency-first and records its decisions in the immutable
`ResolvedPlan`.

## Runtime

Register the selected loaders and adapters, then create one runtime for the host:

```ts
import {
  FMRRuntime,
  ModuleAdapterRegistry,
  ModuleLoaderRegistry,
} from '@federated-module-runtime/core';

const loaders = new ModuleLoaderRegistry();
const adapters = new ModuleAdapterRegistry();

loaders.register(esmLoader);
adapters.register(domAdapter);

const runtime = new FMRRuntime({
  runtimeId: 'web-shell',
  loaders,
  adapters,
});

await runtime.activate(plan, {
  mountTargets: new Map([['commerce.catalog', { id: 'catalog-slot', value: catalogElement }]]),
});
```

### Lifecycle operations

- `activate(plan, options)` activates modules in dependency-first order. `mountTargets` selects
  modules to mount during activation.
- `mount(moduleId, target)` mounts an initialized module.
- `update(moduleId, update)` invokes the module's update hook under per-module lifecycle exclusion.
- `replace(plan, options)` stages replacement generations and publishes them through the selected
  adapter.
- `dispose(moduleId)` disposes one module after its active dependents release it.
- `disposeAll()` performs reverse-activation-order cleanup while keeping the runtime available.
- `shutdown()` closes operation admission and performs terminal cleanup.
- `retryRetired(moduleId)` retries retained, retry-safe adapter cleanup for generations retired by
  replacement.

Each module ID has serialized lifecycle operations. Different module IDs can progress concurrently.
Provider generations remain pinned while dependent modules use their capabilities.

## Resources and cleanup

Modules register owned cleanup callbacks through `context.resources`. Child scopes are supported.
Cleanup runs in reverse registration order and reports every callback failure.

Adapter mount cleanup is tracked independently from module disposal and resource callbacks. Retained
adapter mount ownership can be retried with `retryRetired()`. Module `dispose()` and resource
callbacks are invoked once for their generation or registration; their outcomes remain in disposal
reports and diagnostics.

## Diagnostics

`runtime.diagnostics` exposes:

- `subscribe()` and `subscribeDecisions()` for live records.
- `events()` and `decisions()` for bounded recent history.
- `snapshot()` for runtime state.
- `inspect(moduleId)` for current and retired generations.
- `getTrace(traceId)` for an operation's retained events and decisions.

`maxEvents` and `maxTraces` configure retention. Sequence numbers define record order; timestamps
describe wall-clock time. Listener failures are isolated from lifecycle execution.

## Implementation dependencies

Core uses `semver` for version precedence and range evaluation, `@dagrejs/graphlib` for dependency
graph ordering and cycle detection, and `async-mutex` for per-module asynchronous exclusion. FMR
owns the module-specific resolution policy, capability selection, lifecycle and generation
ownership.
