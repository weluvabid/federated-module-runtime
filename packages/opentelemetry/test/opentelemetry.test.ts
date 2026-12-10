import { describe, expect, it, vi } from 'vitest';
import { SpanStatusCode, type Context, type Span, type Tracer } from '@opentelemetry/api';
import type {
  RuntimeDecision,
  RuntimeDiagnostics,
  RuntimeEvent,
} from '@federated-module-runtime/contracts';
import { instrumentRuntimeDiagnostics } from '../src/index.js';

function createDiagnostics() {
  let eventListener: ((event: RuntimeEvent) => void) | undefined;
  let decisionListener: ((decision: RuntimeDecision) => void) | undefined;
  const unsubscribeEvents = vi.fn(() => {
    eventListener = undefined;
  });
  const unsubscribeDecisions = vi.fn(() => {
    decisionListener = undefined;
  });
  const diagnostics = {
    subscribe: vi.fn((listener: (event: RuntimeEvent) => void) => {
      eventListener = listener;

      return unsubscribeEvents;
    }),
    subscribeDecisions: vi.fn((listener: (decision: RuntimeDecision) => void) => {
      decisionListener = listener;

      return unsubscribeDecisions;
    }),
    events: () => [],
    decisions: () => [],
    snapshot: () => ({
      runtimeId: 'runtime-1',
      sequence: 0,
      capturedAt: 0,
      droppedEvents: 0,
      droppedDecisions: 0,
      instances: [],
    }),
    inspect: () => [],
    getTrace: () => undefined,
  } as unknown as RuntimeDiagnostics;

  return {
    diagnostics,
    emitEvent: (event: RuntimeEvent) => eventListener?.(event),
    emitDecision: (decision: RuntimeDecision) => decisionListener?.(decision),
    unsubscribeEvents,
    unsubscribeDecisions,
  };
}

function createSpan(): Span & {
  readonly setAttributes: ReturnType<typeof vi.fn>;
  readonly setStatus: ReturnType<typeof vi.fn>;
  readonly addEvent: ReturnType<typeof vi.fn>;
  readonly end: ReturnType<typeof vi.fn>;
} {
  return {
    setAttributes: vi.fn(),
    setStatus: vi.fn(),
    addEvent: vi.fn(),
    end: vi.fn(),
  } as unknown as Span & {
    readonly setAttributes: ReturnType<typeof vi.fn>;
    readonly setStatus: ReturnType<typeof vi.fn>;
    readonly addEvent: ReturnType<typeof vi.fn>;
    readonly end: ReturnType<typeof vi.fn>;
  };
}

describe('OpenTelemetry diagnostics bridge', () => {
  it('exports lifecycle events as completed spans with FMR correlation attributes', () => {
    const { diagnostics, emitEvent } = createDiagnostics();
    const span = createSpan();
    const tracer = { startSpan: vi.fn(() => span) } as unknown as Tracer;

    instrumentRuntimeDiagnostics(diagnostics, { tracer });

    emitEvent({
      runtimeId: 'runtime-1',
      sequence: 8,
      traceId: 'fmr-trace-id',
      spanId: 'fmr-operation-id',
      operationId: 'fmr-operation-id',
      moduleId: 'app.shell',
      artifactId: 'app-shell-v2',
      generation: 2,
      operation: 'replace',
      phase: 'commit',
      outcome: 'success',
      timestamp: 2_000,
      durationMs: 125,
    });

    expect(tracer.startSpan).toHaveBeenCalledWith(
      'fmr.replace.commit',
      { startTime: 1_875 },
      expect.anything(),
    );
    expect(span.setAttributes).toHaveBeenCalledWith(
      expect.objectContaining({
        'fmr.runtime.id': 'runtime-1',
        'fmr.sequence': 8,
        'fmr.trace.id': 'fmr-trace-id',
        'fmr.operation.id': 'fmr-operation-id',
        'fmr.module.id': 'app.shell',
        'fmr.artifact.id': 'app-shell-v2',
        'fmr.generation': 2,
        'fmr.outcome': 'success',
      }),
    );
    expect(span.end).toHaveBeenCalledWith(2_000);
  });

  it('records failures without exporting raw error messages by default', () => {
    const { diagnostics, emitEvent } = createDiagnostics();
    const span = createSpan();
    const tracer = { startSpan: vi.fn(() => span) } as unknown as Tracer;

    instrumentRuntimeDiagnostics(diagnostics, { tracer });
    emitEvent({
      runtimeId: 'runtime-1',
      sequence: 9,
      traceId: 'trace-1',
      spanId: 'operation-1',
      operationId: 'operation-1',
      operation: 'activate',
      phase: 'initialize',
      outcome: 'failure',
      timestamp: 3_000,
      error: {
        code: 'INITIALIZATION_FAILED',
        origin: 'module',
        message: 'contains potentially sensitive application data',
        retryable: false,
      },
    });

    expect(span.setStatus).toHaveBeenCalledWith({ code: SpanStatusCode.ERROR });
    expect(span.setAttributes).toHaveBeenCalledWith(
      expect.objectContaining({
        'fmr.error.code': 'INITIALIZATION_FAILED',
        'fmr.error.origin': 'module',
        'fmr.error.retryable': false,
      }),
    );
    expect(span.setAttributes.mock.calls[0]?.[0]).not.toHaveProperty('exception.message');
    expect(span.addEvent).toHaveBeenCalledWith(
      'exception',
      expect.objectContaining({
        'exception.type': 'INITIALIZATION_FAILED',
        'fmr.error.origin': 'module',
      }),
    );
  });

  it('exports runtime decisions and optionally includes decision details', () => {
    const { diagnostics, emitDecision } = createDiagnostics();
    const span = createSpan();
    const tracer = { startSpan: vi.fn(() => span) } as unknown as Tracer;

    instrumentRuntimeDiagnostics(diagnostics, {
      tracer,
      now: () => 4_000,
      includeDecisionDetails: true,
    });
    emitDecision({
      runtimeId: 'runtime-1',
      sequence: 10,
      traceId: 'trace-2',
      operationId: 'operation-2',
      subject: 'module:app.shell',
      outcome: 'selected',
      reason: 'resolved plan activation completed',
      moduleId: 'app.shell',
      artifactId: 'app-shell-v2',
      details: { source: 'policy' },
    });

    expect(tracer.startSpan).toHaveBeenCalledWith(
      'fmr.decision',
      { startTime: 4_000 },
      expect.anything(),
    );
    expect(span.setAttributes).toHaveBeenCalledWith(
      expect.objectContaining({
        'fmr.decision.subject': 'module:app.shell',
        'fmr.decision.outcome': 'selected',
        'fmr.decision.details': '{"source":"policy"}',
      }),
    );
    expect(span.end).toHaveBeenCalledWith(4_000);
  });

  it('uses the supplied parent context and unsubscribes both listeners', () => {
    const { diagnostics, emitEvent, emitDecision, unsubscribeEvents, unsubscribeDecisions } =
      createDiagnostics();
    const span = createSpan();
    const parent = {} as Context;
    const parentContext = vi.fn(() => parent);
    const tracer = { startSpan: vi.fn(() => span) } as unknown as Tracer;

    const stop = instrumentRuntimeDiagnostics(diagnostics, {
      tracer,
      parentContext,
      now: () => 5_000,
    });

    emitEvent({
      runtimeId: 'runtime-1',
      sequence: 1,
      traceId: 'trace-3',
      spanId: 'span-3',
      operationId: 'operation-3',
      operation: 'dispose',
      phase: 'complete',
      outcome: 'success',
      timestamp: 5_000,
    });
    emitDecision({
      runtimeId: 'runtime-1',
      sequence: 2,
      traceId: 'trace-3',
      operationId: 'operation-3',
      subject: 'module:app.shell',
      outcome: 'selected',
      reason: 'test',
    });

    expect(parentContext).toHaveBeenCalledTimes(2);
    expect(tracer.startSpan).toHaveBeenNthCalledWith(
      1,
      'fmr.dispose.complete',
      { startTime: 5_000 },
      parent,
    );
    expect(tracer.startSpan).toHaveBeenNthCalledWith(
      2,
      'fmr.decision',
      { startTime: 5_000 },
      parent,
    );

    stop();
    expect(unsubscribeEvents).toHaveBeenCalledOnce();
    expect(unsubscribeDecisions).toHaveBeenCalledOnce();
  });
});
