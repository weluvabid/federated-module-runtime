# FMR browser host example

A minimal browser host that composes the existing integrations:

- `@federated-module-runtime/core` owns planning, lifecycle, generation ownership and diagnostics.
- `@federated-module-runtime/esm-loader` resolves immutable artifact IDs to native ESM URLs.
- `@federated-module-runtime/dom` owns DOM instantiation, mounting and atomic replacement.
- `@federated-module-runtime/opentelemetry` bridges runtime events and decisions to the host's configured OpenTelemetry API provider.

This is an integration example, not another runtime package or framework abstraction.

## Run

From the workspace root:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm exec tsup --config browser-tests/host.tsup.config.ts
node examples/browser-host/server.mjs
```

Open `http://127.0.0.1:4173/examples/browser-host/`.

The host provides three operations:

1. Activate catalog release 1 through the native ESM loader and DOM adapter.
2. Replace it with release 2 using the adapter's atomic DOM handoff.
3. Shut down the runtime, releasing the mounted generation and retaining read-only diagnostics.

## OpenTelemetry

The host attaches `instrumentRuntimeDiagnostics()` before activation. The integration uses the globally configured OpenTelemetry API provider. This example intentionally does not install an SDK or exporter: configure those in the consuming application. With no provider registered, the API's no-op implementation is used and runtime behavior is unchanged.

## Artifact resolution and integrity

The example resolver allowlists the two artifact IDs and maps them to immutable, version-specific ESM URLs relative to the host page. The sample manifests use placeholder integrity metadata because the native ESM loader does not independently verify downloaded bytes. A production host must publish immutable artifacts and enforce its integrity/trust policy in the deployment and resolution pipeline before making a specifier executable.

## Browser validation

The Playwright browser suite starts the built-in static server and exercises the real native ESM import path, FMR planner/runtime, DOM adapter, and OpenTelemetry bridge together:

```sh
pnpm test:browser
```

The static server uses Node's built-in HTTP and filesystem APIs; the example adds no runtime package dependency.
