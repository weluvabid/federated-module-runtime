# Native ESM browser host

This example shows how a host composes FMR core with an artifact loader, a framework adapter and
diagnostics.

## What it demonstrates

1. Register two catalog releases in `ModuleRegistry`.
2. Resolve a release through `createResolutionPlan()`.
3. Acquire its artifact through the native ESM loader.
4. Create and mount its DOM module through the DOM adapter.
5. Replace release 1 with release 2 through an atomic DOM handoff.
6. Observe lifecycle events and shut down the runtime.

The host composes these packages:

- `@federated-module-runtime/core` — planning, lifecycle, generation ownership and diagnostics.
- `@federated-module-runtime/esm-loader` — artifact resolution and native ESM acquisition.
- `@federated-module-runtime/dom` — DOM module instantiation, mount ownership and replacement.
- `@federated-module-runtime/opentelemetry` — bridge from FMR diagnostics to the configured
  OpenTelemetry API provider.

## Run

From the workspace root:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm exec tsup --config browser-tests/host.tsup.config.ts
node examples/browser-host/server.mjs
```

Open `http://127.0.0.1:4173/examples/browser-host/`.

Use the controls to activate catalog release 1, replace it with release 2 and shut down the runtime.
The page displays the mounted module and the runtime lifecycle event sequence.

## Artifact resolution

The example resolver maps the two artifact IDs to version-specific ESM specifiers. The first release
uses a bare specifier resolved by the document's import map; the second uses an absolute URL. The
sample manifest carries a format-valid placeholder digest. A deployed host supplies the digest
produced by its artifact publishing pipeline and applies its release trust policy before resolving
the executable specifier.

## OpenTelemetry

The host attaches `instrumentRuntimeDiagnostics()` before activation. The bridge uses the globally
configured OpenTelemetry API provider. Configure an SDK and exporter in the consuming application
when spans should be exported. The host can also observe FMR records directly through
`runtime.diagnostics.subscribe()`.

## Browser tests

The Playwright suite exercises the native ESM import path, planner, runtime, DOM adapter,
replacement and diagnostics bridge in Chromium, Firefox and WebKit:

```sh
pnpm test:browser
```
