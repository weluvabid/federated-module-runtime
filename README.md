# Federated Module Runtime

**FMR** is a framework- and delivery-agnostic governance and coordination runtime for independently developed frontend modules.

The kernel owns module coordination and lifecycle semantics. External loaders and framework adapters translate their native behavior into FMR contracts; the kernel does not depend on those ecosystems.

## Development

Requirements: Node.js 22 or newer and pnpm 12.27.0.

```sh
pnpm install
pnpm check
pnpm build
```

Install the repository's local Git hooks with:

```sh
pnpm hooks:install
```

## Packages

- `@federated-module-runtime/contracts` — canonical integration and runtime contracts.
- `@federated-module-runtime/core` — the coordination kernel.
- `@federated-module-runtime/opentelemetry` — optional OpenTelemetry API bridge for runtime events and decisions.
- `@federated-module-runtime/dom` — optional framework-neutral browser DOM adapter with atomic root-element replacement.
- `@federated-module-runtime/esm-loader` — optional native ECMAScript module acquisition integration.
- `@federated-module-runtime/webpack` — optional Webpack 5 Module Federation remote-container integration.
- `@federated-module-runtime/react` — optional React DOM lifecycle and atomic-mount adapter.
- `@federated-module-runtime/vue` — optional Vue 3 DOM lifecycle and atomic-mount adapter.
- `@federated-module-runtime/svelte` — optional Svelte 5 DOM lifecycle and atomic-mount adapter.
- `@federated-module-runtime/ember` — optional Ember Application lifecycle and atomic-mount adapter.

## End-to-end browser host

The `examples/browser-host` application composes the native ESM loader, DOM adapter, core planner/runtime and OpenTelemetry diagnostics bridge in one real browser host. It demonstrates activation, atomic replacement and terminal shutdown without adding a framework dependency.

Run the browser integration suite (which builds the host bundle and starts the static example server):

```sh
pnpm test:browser
```

See [`examples/browser-host/README.md`](examples/browser-host/README.md) to run the host manually.
