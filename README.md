# Federated Module Runtime

**FMR is a coordination runtime for independently developed frontend modules.** It gives a host
platform one place to define and apply integration policy across module identity, versions,
dependencies, capabilities, artifact loading, framework integration and lifecycle.

I started FMR after running into the same problem across cross-team frontend work: teams built
federated modules independently, then each team made its own decisions about how those modules
should be loaded, connected, mounted and replaced. Those decisions often worked locally. Across the
application, they produced inconsistent integration rules, cross-team friction and technical debt
that the platform team had to absorb.

I wanted those rules to live in explicit contracts and a runtime, not in assumptions every team had
to rediscover. Teams keep ownership of their modules. The platform defines the integration policy.
FMR coordinates how the modules work together.

## What FMR coordinates

| Concern               | FMR responsibility                                                                      |
| --------------------- | --------------------------------------------------------------------------------------- |
| Module identity       | Module IDs, release versions and artifact identity                                      |
| Dependencies          | Version constraints, optional dependencies and dependency ordering                      |
| Capabilities          | Declared requirements, providers and host-supplied capabilities                         |
| Artifact acquisition  | Registered loaders for native ESM, Webpack Module Federation and other delivery systems |
| Framework integration | Registered adapters for DOM, React, Vue, Svelte, Ember and other runtimes               |
| Lifecycle             | Initialization, preparation, mounting, updates, disposal and shutdown                   |
| Replacement           | Generation staging and atomic mount publication                                         |
| Diagnostics           | Lifecycle events, resolution decisions, inspection and traces                           |

The host owns the registry, resolution policy, integration registrations and mount targets. FMR
applies those choices through one runtime contract. Core stays framework- and delivery-agnostic;
framework lifecycle lives in adapters, and artifact acquisition lives in loaders.

## How it works

```mermaid
flowchart TD
    A[Module manifests] --> B[Module registry]
    B --> C[Resolution planner]
    C --> D[Immutable resolved plan]
    D --> E[FMR runtime]
    E --> F[Loader registry]
    F --> G[Artifact loader]
    G --> H[Loaded module namespace]
    H --> I[Adapter registry]
    I --> J[Framework adapter]
    J --> K[Module lifecycle and mount]
    E --> L[Diagnostics]
```

1. **Manifests** describe module identity, artifact, loader, adapter, dependencies and capabilities.
2. **The registry** validates and stores module versions in immutable snapshots.
3. **The planner** selects compatible versions, resolves providers and produces a dependency-first
   plan.
4. **Loaders** acquire the selected module artifact.
5. **Adapters** create the framework-specific module instance and implement its mount lifecycle.
6. **The runtime** coordinates activation, updates, replacement, cleanup and shutdown.
7. **Diagnostics** expose the decisions and lifecycle events to the host.

Loaders and adapters are separate integration points. A loader answers _where does this module come
from?_ An adapter answers _how does this module participate in the runtime and its host?_ The core
coordinates both through the contracts package.

## Design principles

- **Make integration policy explicit.** Manifests describe dependencies and capabilities as data
  that can be inspected and resolved before activation.
- **Resolve before execution.** The planner creates an immutable plan against a registry snapshot
  and a versioned policy revision.
- **Keep acquisition separate from lifecycle.** Delivery systems provide module namespaces;
  framework adapters translate those namespaces into FMR instances.
- **Preserve module ownership.** Each module generation owns its lifecycle instance and registered
  resources. The runtime coordinates when those resources become active and when they are released.
- **Stage before publishing.** Replacement prepares a new generation before the adapter performs the
  mount handoff.
- **Make decisions observable.** Resolution decisions and lifecycle events carry stable sequence
  numbers and can be inspected or exported.

The architecture and the reasoning behind these decisions are documented in
[Architecture](docs/architecture.md).

## Where FMR fits

FMR is useful when independently developed frontend modules need a shared integration model:

- **Cross-team microfrontends:** teams publish catalog, checkout, account and analytics modules
  under common dependency and lifecycle rules.
- **Enterprise application platforms:** product groups contribute modules to a shared application
  shell.
- **Gradual framework migrations:** React, Vue and Svelte modules can coexist behind independently
  registered adapters, each paired with its module application runtime.
- **Plugin and extension systems:** modules declare capabilities they provide and require; the host
  resolves providers and grants access.
- **Independent module releases:** a host stages a new artifact and publishes its generation without
  replacing the entire application.

## Try the golden-path demo

The interactive demo runs three independently authored modules—React, Vue and Svelte—inside one
host-owned FMR runtime. Activate all three, replace the active React generation without disturbing
the other modules, then shut down the runtime and inspect the lifecycle stream.

**[Open the live demo](https://weluvabid.github.io/federated-module-runtime/)**

Run it locally from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

The [golden-path demo guide](examples/vite-demo/README.md) explains the host composition, module
artifacts, replacement sequence and GitHub Pages deployment.

### Native ESM host example

The focused [browser host example](examples/browser-host/README.md) demonstrates native ESM loading,
the DOM adapter, atomic replacement and OpenTelemetry diagnostics without a framework runtime.

## Packages

### Runtime and contracts

- [`@federated-module-runtime/contracts`](packages/contracts/README.md) — manifests, lifecycle,
  loader, adapter, capability and diagnostics contracts.
- [`@federated-module-runtime/core`](packages/core/README.md) — module registry, resolution planner,
  integration registries and coordination runtime.

### Artifact loaders

- [`@federated-module-runtime/esm-loader`](packages/esm-loader/README.md) — native ECMAScript module
  acquisition.
- [`@federated-module-runtime/webpack`](packages/webpack/README.md) — Webpack 5 Module Federation
  remote-container integration.

### Framework adapters

- [`@federated-module-runtime/dom`](packages/dom/README.md) — framework-neutral DOM root
  integration.
- [`@federated-module-runtime/react`](packages/react/README.md) — React DOM lifecycle integration.
- [`@federated-module-runtime/vue`](packages/vue/README.md) — Vue 3 DOM lifecycle integration.
- [`@federated-module-runtime/svelte`](packages/svelte/README.md) — Svelte 5 DOM lifecycle
  integration.
- [`@federated-module-runtime/ember`](packages/ember/README.md) — Ember Application lifecycle
  integration.

### Observability

- [`@federated-module-runtime/opentelemetry`](packages/opentelemetry/README.md) — OpenTelemetry
  spans for runtime events and decisions.

## Compatibility

| Integration       | Supported runtime                   |
| ----------------- | ----------------------------------- |
| React adapter     | React and React DOM 18–19           |
| Vue adapter       | Vue 3.4 and later in the Vue 3 line |
| Svelte adapter    | Svelte 5                            |
| Ember adapter     | `ember-source` `>=3.28.0 <8`        |
| Webpack loader    | Webpack 5 Module Federation         |
| Native ESM loader | JavaScript platform `import()`      |

Each framework adapter accepts the runtime used by its module application. Register adapters with
distinct IDs when multiple framework runtime versions coexist.

## Development

Requirements: Node.js 22 or newer and pnpm 12.27.0.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm build
pnpm test:browser
```

Install the repository's local Git hooks with:

```sh
pnpm hooks:install
```

FMR is released under the [MIT License](LICENSE).
