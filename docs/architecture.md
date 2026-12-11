# FMR architecture

FMR coordinates independently developed frontend modules through explicit manifests, versioned
integration contracts and one host-owned runtime.

The design separates four responsibilities: declaring modules, resolving a compatible set, acquiring
artifacts, and running their lifecycle.

## System model

```mermaid
flowchart TB
    subgraph Declaration[Module declaration]
      M[Module manifests]
      R[ModuleRegistry]
      M --> R
    end
    subgraph Planning[Resolution]
      P[createResolutionPlan]
      S[Registry snapshot + policy]
      R --> S --> P
      P --> RP[ResolvedPlan]
    end
    subgraph Execution[Runtime execution]
      RT[FMRRuntime]
      RP --> RT
      LR[ModuleLoaderRegistry] --> L[ModuleLoader]
      AR[ModuleAdapterRegistry] --> A[ModuleAdapter]
      RT --> LR
      RT --> AR
      L --> LM[Loaded module namespace]
      LM --> A
      A --> I[ModuleInstance]
      I --> LC[Lifecycle and mount]
    end
    RT --> D[Diagnostics]
```

### Manifests

A manifest is static JSON-compatible metadata. It identifies one module release and selects the
integrations that handle it.

| Field             | Purpose                                                      |
| ----------------- | ------------------------------------------------------------ |
| `manifestVersion` | Manifest schema version                                      |
| `contractVersion` | FMR module contract version                                  |
| `id`              | Stable module identity                                       |
| `version`         | Structured SemVer release version                            |
| `artifact`        | Artifact ID and SRI-formatted digest                         |
| `loader`          | Loader ID and JSON options for artifact acquisition          |
| `adapter`         | Adapter ID and JSON options for framework integration        |
| `dependencies`    | Required or optional module dependencies with version ranges |
| `requires`        | Required or optional capability versions                     |
| `provides`        | Capabilities and versions declared by the module             |

Manifests contain data rather than executable callbacks. Integration-specific options are
interpreted by the loader or adapter selected by the descriptor.

`artifact.integrity` stores an SRI-style digest for the selected artifact. The host artifact
publishing and resolution pipeline verifies the digest before making the executable artifact
available to its loader.

FMR uses structured semantic versions and interval-based version ranges. A range can define
inclusive or exclusive lower and upper bounds, exact exclusions and prerelease handling.

### Registry snapshots

`ModuleRegistry` stores multiple versions of a module. Registration validates, copies and freezes
each manifest. `snapshot()` returns an immutable registry view with a stable revision identity.

A planner run uses one snapshot, so changes made to the registry afterwards do not change the plan
being executed.

### Resolution planner

`createResolutionPlan(snapshot, requests, policy)` selects a compatible version for each requested
module and its dependency graph.

The planner:

- Selects one version per module ID across the resolved graph. - Evaluates structured SemVer ranges.
  - Orders dependencies before dependents. - Detects dependency cycles. - Resolves capability
    providers from module declarations or host capabilities. - Applies explicit provider selections
    when a capability has multiple candidates. - Omits optional dependencies when no compatible
    provider is available. - Records selection and omission decisions in the returned plan. - Uses
    deterministic candidate ordering and bounded backtracking to find a compatible graph.

`ResolutionPolicy.revision` identifies the policy used to produce the plan. `capabilityProviders`
selects providers for specific capabilities; `hostCapabilities` declares capabilities supplied by
the host during planning. The runtime receives the corresponding host capability values as
`CapabilityBinding` entries through `FMRRuntimeOptions.hostCapabilities`.

The result is an immutable `ResolvedPlan` containing the registry snapshot ID, policy revision, root
requests, dependency-first modules and resolution decisions.

## Integration boundaries

FMR uses two independent integration registries.

### Module loaders

A `ModuleLoader` receives a `LoadRequest` and an `AbortSignal`, then returns a `LoadedModule`
containing the selected manifest and acquired namespace value.

The loader owns artifact acquisition. The host supplies artifact resolution and delivery
configuration.

Current integrations:

- `native-esm` — resolves an artifact identity to a native ECMAScript module specifier and uses
  `import()`. - `webpack-mf` — initializes a Webpack 5 remote container, retrieves an exposed module
  and returns its exports.

### Module adapters

A `ModuleAdapter` converts the loaded namespace into a `ModuleInstance` and declares its mount
capabilities.

An adapter may provide lifecycle integration without DOM mounting, support mounting, or support
mounting with atomic replacement. Mounting adapters implement `prepareMount`, `commitMount`,
`abortMount` and `releaseMount`.

Current integrations:

| Adapter ID    | Package                            | Module entry point          |
| ------------- | ---------------------------------- | --------------------------- |
| `browser-dom` | `@federated-module-runtime/dom`    | `getMountElement(context)`  |
| `react-dom`   | `@federated-module-runtime/react`  | `render(context)`           |
| `vue-dom`     | `@federated-module-runtime/vue`    | `getRootComponent(context)` |
| `svelte-dom`  | `@federated-module-runtime/svelte` | `getComponent(context)`     |
| `ember-dom`   | `@federated-module-runtime/ember`  | `getApplication(context)`   |

Framework adapters own framework instances and the DOM containers they create. Their runtime
functions are supplied by the corresponding application, which allows separate framework versions to
be registered under distinct adapter IDs.

## Module lifecycle

A module exports `createFMRModule(context)`. The adapter invokes that factory and validates the
returned lifecycle instance.

The runtime coordinates these operations:

| Operation         | Module hook or integration     | Purpose                                                 |
| ----------------- | ------------------------------ | ------------------------------------------------------- |
| Load              | `ModuleLoader.load()`          | Acquire the selected artifact                           |
| Instantiate       | `ModuleAdapter.instantiate()`  | Create the framework-facing module instance             |
| Initialize        | `ModuleInstance.initialize()`  | Set up the generation and publish declared capabilities |
| Prepare           | `ModuleInstance.prepare()`     | Stage module-specific replacement work                  |
| Mount preparation | `ModuleAdapter.prepareMount()` | Build an unpublished mount                              |
| Commit            | `ModuleAdapter.commitMount()`  | Publish the mount and transfer ownership                |
| Update            | `ModuleInstance.update()`      | Apply module data updates                               |
| Release           | `ModuleAdapter.releaseMount()` | Release a published or retired mount                    |
| Dispose           | `ModuleInstance.dispose()`     | Release module-owned resources                          |

`prepare()` and `update()` are optional. The runtime passes a `RuntimeContext` to lifecycle hooks.
It includes module and artifact identity, instance ID, generation, an `AbortSignal`, a resource
scope and access to resolved capabilities.

A module can publish only capabilities declared in its manifest, and publication is available during
`initialize()`. The runtime grants dependent modules access to resolved capability bindings and pins
provider generations while dependents use them.

## Mounting and replacement

Mounting adapters prepare their framework root in a detached, adapter-owned container. The runtime
asks the adapter to commit that prepared mount to the host's `MountTarget`.

Adapters that advertise `atomicReplacement` provide a single publication handoff:

1. The current generation remains mounted while the next generation loads, instantiates, initializes
   and prepares. 2. The adapter validates the prepared mount and current handle. 3. The adapter
   publishes the new root and returns the exact previous handle as `retired`. 4. The runtime makes
   the new generation current. 5. The previous generation is disposed after the handoff.

A failed preparation or commit leaves the current published mount in place. A successful handoff
gives the runtime a distinct retired generation to clean up. A module with active dependents remains
pinned until those dependents release it.

Each module ID has a monotonically increasing generation number. Generations have independent
instances, cancellation signals, resources and mount ownership.

## Concurrency and cancellation

The runtime serializes lifecycle operations per module. Independent module IDs can progress
concurrently while dependency order and provider ownership remain enforced.

Each generation receives an `AbortSignal`. Disposal requests abort in-flight generation work before
cleanup enters the module's serialized lifecycle slot. Cleanup hooks receive a fresh cleanup context
so teardown can run after the generation signal has been aborted.

Loaders and module hooks receive the signal and use it to stop their own asynchronous work. The
runtime waits for admitted lifecycle operations to settle before completing terminal shutdown.

## Resource ownership and cleanup

`RuntimeContext.resources` is a `ResourceScope`. Modules can register cleanup callbacks and create
child scopes. FMR invokes callbacks in reverse registration order, attempts every callback and
returns a report containing attempted, successful and failed cleanup counts.

Adapter mount cleanup is tracked separately from module disposal and resource callbacks. Failed
adapter cleanup for a retained generation can be retried with `retryRetired(moduleId)`. Module
`dispose()` and registered resource cleanup callbacks are invoked once per generation or
registration, and their failures remain visible in disposal reports and diagnostics.

`disposeAll()` disposes active modules in reverse activation order and leaves the runtime available
for later activation. `shutdown()` closes operation admission, waits for admitted work and performs
terminal disposal of current and retired generations. Repeated shutdown calls share the same
completion report.

## Diagnostics

`runtime.diagnostics` exposes a read-only interface:

- `subscribe(listener)` for lifecycle events. - `subscribeDecisions(listener)` for planner/runtime
  decisions. - `events()` and `decisions()` for retained recent records. - `snapshot()` for the
  current runtime and generation state. - `inspect(moduleId)` for one module's current and retired
  generations. - `getTrace(traceId)` for the retained event and decision sequence of an operation
  trace.

Event and decision records carry a monotonic `sequence` for ordering. Timestamps are wall-clock
metadata. Event, decision and trace retention are bounded by the runtime's `maxEvents` and
`maxTraces` options.

The optional OpenTelemetry integration converts lifecycle events and decisions into completed spans.
The host configures its OpenTelemetry SDK and exporter.

## Design decisions

### Why manifests are data

A platform can inspect module requirements, versions and integration selections before loading
executable code. This gives the planner a stable input and makes resolution decisions reproducible
against a registry snapshot and policy revision.

### Why loaders and adapters are separate

Artifact delivery and framework lifecycle change for different reasons. A module may move from
native ESM to Webpack Module Federation without changing its React lifecycle integration. A module
may change framework while keeping its artifact delivery path. Separate registries let the host
compose those choices independently.

### Why framework runtimes are injected

A module's components must run against the framework runtime they were built with. Each adapter
receives the matching runtime from its application and can be registered with a distinct ID. This
allows different framework versions to coexist within one FMR runtime.

### Why replacement uses generations

A new artifact is prepared as a separate generation. The existing generation retains its resources
and mount until the adapter commits the new root. The handoff provides a precise point at which the
new generation becomes current and the previous generation becomes retired.

### Why diagnostics are part of the runtime

Resolution and lifecycle decisions are operationally important in a federated application. FMR
exposes them as structured records so the host can inspect decisions, correlate operations and
connect runtime activity to its observability system.
