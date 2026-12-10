# FMR OpenTelemetry integration

Optional bridge from FMR's bounded diagnostics stream to the OpenTelemetry API.

This package depends on `@opentelemetry/api`, not an SDK or exporter. Configure an OpenTelemetry
SDK/exporter in the host application. The FMR core remains independent of OpenTelemetry.

## Usage

```ts
import { FMRRuntime } from '@federated-module-runtime/core';
import { instrumentRuntimeDiagnostics } from '@federated-module-runtime/opentelemetry';

const runtime = new FMRRuntime({ runtimeId: 'shell', loaders, adapters });

const stopInstrumentation = instrumentRuntimeDiagnostics(runtime.diagnostics, {
  tracerName: 'my-application/fmr',
});

// Later, during application shutdown:
stopInstrumentation();
```

The bridge creates one completed span for each FMR lifecycle event and one span for each runtime
decision. FMR trace and operation identifiers are preserved as span attributes for correlation;
they are not rewritten as W3C trace/span identifiers. An optional `parentContext` callback lets a
host attach exported spans to an active OpenTelemetry trace.

The bridge is observational: failures in OpenTelemetry instrumentation are isolated by FMR's
diagnostics listener boundary and cannot change lifecycle outcomes. It does not install an SDK,
configure exporters, or mutate the active OpenTelemetry context.

## Options

- `tracerName`: instrumentation scope name; defaults to `@federated-module-runtime/opentelemetry`.
- `tracerVersion`: optional instrumentation scope version.
- `tracer`: supply an already configured API tracer instead of resolving one globally.
- `parentContext`: resolve an OpenTelemetry parent context for each event or decision.
- `includeErrorMessage`: include raw FMR error messages; disabled by default to reduce accidental
  sensitive-data export.
- `includeDecisionDetails`: serialize decision details into an attribute; disabled by default.
- `now`: clock used for decision span timestamps; defaults to `Date.now`.

FMR lifecycle events with durations use their recorded start/end timestamps. Event timestamps are
used as descriptive epoch milliseconds, not as ordering primitives. Event and decision ordering
continues to be defined by FMR's monotonic sequence numbers.
