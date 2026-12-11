# @federated-module-runtime/opentelemetry

OpenTelemetry bridge for FMR diagnostics. It converts runtime lifecycle events and resolution
decisions into completed OpenTelemetry spans, preserving FMR identifiers as span attributes for
correlation.

## Install

```sh
pnpm add @federated-module-runtime/opentelemetry @opentelemetry/api
```

The host configures its OpenTelemetry SDK and exporter. FMR core remains independent of
OpenTelemetry.

## Usage

```ts
import { FMRRuntime } from '@federated-module-runtime/core';
import { instrumentRuntimeDiagnostics } from '@federated-module-runtime/opentelemetry';

const runtime = new FMRRuntime({ runtimeId: 'shell', loaders, adapters });

const stopInstrumentation = instrumentRuntimeDiagnostics(runtime.diagnostics, {
  tracerName: 'web-shell/fmr',
});

// During application shutdown:
stopInstrumentation();
```

The bridge subscribes to both lifecycle events and runtime decisions. The returned function
unsubscribes both listeners.

## Options

- `tracerName`: instrumentation scope name; defaults to `@federated-module-runtime/opentelemetry`.
- `tracerVersion`: instrumentation scope version.
- `tracer`: supply an already configured API tracer.
- `parentContext`: resolve a parent OpenTelemetry context for each event or decision.
- `includeErrorMessage`: include error messages as span attributes; disabled by default.
- `includeDecisionDetails`: serialize decision details into an attribute; disabled by default.
- `now`: clock for decision span timestamps; defaults to `Date.now`.

FMR trace, operation and sequence identifiers are retained as attributes. Event timestamps describe
wall-clock time; sequence numbers define event and decision order.
