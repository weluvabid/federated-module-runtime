import { context, SpanStatusCode, trace, type Context, type Tracer } from '@opentelemetry/api';
import type {
  RuntimeDecision,
  RuntimeDiagnostics,
  RuntimeEvent,
} from '@federated-module-runtime/contracts';

export type FMRDiagnosticRecord = RuntimeEvent | RuntimeDecision;

export interface OpenTelemetryInstrumentationOptions {
  /** OpenTelemetry instrumentation scope name. */
  readonly tracerName?: string;
  readonly tracerVersion?: string;
  /** Supply a tracer explicitly, otherwise use the globally configured provider. */
  readonly tracer?: Tracer;
  /** Resolve a parent context per record; defaults to the active OpenTelemetry context. */
  readonly parentContext?: (record: FMRDiagnosticRecord) => Context;
  /** Error messages may contain application data and are omitted by default. */
  readonly includeErrorMessage?: boolean;
  /** Decision details may contain application data and are omitted by default. */
  readonly includeDecisionDetails?: boolean;
  /** Clock for decision spans; defaults to Date.now. */
  readonly now?: () => number;
}

const DEFAULT_TRACER_NAME = '@federated-module-runtime/opentelemetry';

function eventAttributes(
  event: RuntimeEvent,
  includeErrorMessage: boolean,
): Record<string, string | number | boolean> {
  return {
    'fmr.runtime.id': event.runtimeId,
    'fmr.sequence': event.sequence,
    'fmr.trace.id': event.traceId,
    'fmr.span.id': event.spanId,
    ...(event.parentSpanId === undefined ? {} : { 'fmr.parent.span.id': event.parentSpanId }),
    'fmr.operation.id': event.operationId,
    'fmr.operation': event.operation,
    'fmr.phase': event.phase,
    'fmr.outcome': event.outcome,
    ...(event.moduleId === undefined ? {} : { 'fmr.module.id': event.moduleId }),
    ...(event.artifactId === undefined ? {} : { 'fmr.artifact.id': event.artifactId }),
    ...(event.generation === undefined ? {} : { 'fmr.generation': event.generation }),
    ...(event.durationMs === undefined ? {} : { 'fmr.duration_ms': event.durationMs }),
    ...(event.error === undefined
      ? {}
      : {
          'fmr.error.code': event.error.code,
          'fmr.error.origin': event.error.origin,
          'fmr.error.retryable': event.error.retryable,
          ...(includeErrorMessage ? { 'exception.message': event.error.message } : {}),
        }),
  };
}

function decisionAttributes(
  decision: RuntimeDecision,
  includeDecisionDetails: boolean,
): Record<string, string | number> {
  return {
    'fmr.runtime.id': decision.runtimeId,
    'fmr.sequence': decision.sequence,
    'fmr.trace.id': decision.traceId,
    'fmr.operation.id': decision.operationId,
    'fmr.decision.subject': decision.subject,
    'fmr.decision.outcome': decision.outcome,
    'fmr.decision.reason': decision.reason,
    ...(decision.moduleId === undefined ? {} : { 'fmr.module.id': decision.moduleId }),
    ...(decision.artifactId === undefined ? {} : { 'fmr.artifact.id': decision.artifactId }),
    ...(includeDecisionDetails && decision.details !== undefined
      ? { 'fmr.decision.details': JSON.stringify(decision.details) }
      : {}),
  };
}

/**
 * Exports FMR lifecycle events and runtime decisions as completed OpenTelemetry spans.
 *
 * This function intentionally uses only the OpenTelemetry API. The host owns SDK/provider and
 * exporter configuration. Call the returned function to unsubscribe both listeners.
 */
export function instrumentRuntimeDiagnostics(
  diagnostics: RuntimeDiagnostics,
  options: OpenTelemetryInstrumentationOptions = {},
): () => void {
  const tracer =
    options.tracer ??
    trace.getTracer(options.tracerName ?? DEFAULT_TRACER_NAME, options.tracerVersion);
  const now = options.now ?? Date.now;
  const includeErrorMessage = options.includeErrorMessage ?? false;
  const includeDecisionDetails = options.includeDecisionDetails ?? false;

  const unsubscribeEvents = diagnostics.subscribe((event) => {
    const startTime =
      event.durationMs === undefined ? event.timestamp : event.timestamp - event.durationMs;
    const parent = options.parentContext?.(event) ?? context.active();
    const span = tracer.startSpan(`fmr.${event.operation}.${event.phase}`, { startTime }, parent);

    span.setAttributes(eventAttributes(event, includeErrorMessage));

    if (event.outcome === 'failure') {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        ...(includeErrorMessage && event.error !== undefined
          ? { message: event.error.message }
          : {}),
      });
    }

    if (event.error !== undefined) {
      span.addEvent('exception', {
        'exception.type': event.error.code,
        'fmr.error.origin': event.error.origin,
        'fmr.error.retryable': event.error.retryable,
        ...(includeErrorMessage ? { 'exception.message': event.error.message } : {}),
      });
    }

    span.end(event.timestamp);
  });

  const unsubscribeDecisions = diagnostics.subscribeDecisions((decision) => {
    const parent = options.parentContext?.(decision) ?? context.active();
    const timestamp = now();
    const span = tracer.startSpan('fmr.decision', { startTime: timestamp }, parent);

    span.setAttributes(decisionAttributes(decision, includeDecisionDetails));
    span.end(timestamp);
  });

  return () => {
    unsubscribeEvents();
    unsubscribeDecisions();
  };
}
