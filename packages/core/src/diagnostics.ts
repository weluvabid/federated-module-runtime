import type {
  ModuleInstanceSnapshot,
  ModuleId,
  RuntimeDecision,
  RuntimeDiagnostics,
  RuntimeEvent,
  RuntimeSnapshot,
  RuntimeTrace,
} from '@federated-module-runtime/contracts';

interface TraceBuffer {
  readonly traceId: string;
  readonly events: RuntimeEvent[];
  readonly decisions: RuntimeDecision[];
  complete: boolean;
}

export interface RuntimeDiagnosticsOptions {
  readonly runtimeId: string;
  readonly maxEvents: number;
  readonly maxTraces: number;
  readonly now: () => number;
}

/** Bounded, read-only diagnostics storage. Listener failures never escape into lifecycle work. */
export class RuntimeDiagnosticsStore implements RuntimeDiagnostics {
  readonly #runtimeId: string;
  readonly #maxEvents: number;
  readonly #maxTraces: number;
  readonly #now: () => number;
  readonly #listeners = new Set<(event: RuntimeEvent) => void>();
  readonly #decisionListeners = new Set<(decision: RuntimeDecision) => void>();
  readonly #events: RuntimeEvent[] = [];
  readonly #decisions: RuntimeDecision[] = [];
  readonly #traces = new Map<string, TraceBuffer>();
  #sequence = 0;
  #droppedEvents = 0;
  #droppedDecisions = 0;
  #instances: readonly ModuleInstanceSnapshot[] = Object.freeze([]);

  constructor(options: RuntimeDiagnosticsOptions) {
    this.#runtimeId = options.runtimeId;
    this.#maxEvents = options.maxEvents;
    this.#maxTraces = options.maxTraces;
    this.#now = options.now;
  }

  get sequence(): number {
    return this.#sequence;
  }

  beginTrace(traceId: string): void {
    this.#traces.set(traceId, {
      traceId,
      events: [],
      decisions: [],
      complete: false,
    });
    this.#pruneTraces();
  }

  completeTrace(traceId: string): void {
    const trace = this.#traces.get(traceId);

    if (trace) {
      trace.complete = true;
    }
  }

  emit(input: Omit<RuntimeEvent, 'runtimeId' | 'sequence' | 'timestamp'>): RuntimeEvent {
    const event: RuntimeEvent = Object.freeze({
      ...input,
      runtimeId: this.#runtimeId,
      sequence: ++this.#sequence,
      timestamp: this.#now(),
    });

    if (this.#events.length === this.#maxEvents) {
      this.#events.shift();
      this.#droppedEvents += 1;
    }

    this.#events.push(event);

    const trace = this.#traces.get(event.traceId);

    if (trace) {
      if (trace.events.length === this.#maxEvents) {
        trace.events.shift();
      }

      trace.events.push(event);
    }

    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch {
        // Diagnostics are observational and must never affect module lifecycle.
      }
    }

    return event;
  }

  decide(input: Omit<RuntimeDecision, 'runtimeId' | 'sequence'>): RuntimeDecision {
    const decision: RuntimeDecision = Object.freeze({
      ...input,
      runtimeId: this.#runtimeId,
      sequence: ++this.#sequence,
    });
    const trace = this.#traces.get(decision.traceId);

    if (this.#decisions.length === this.#maxEvents) {
      this.#decisions.shift();
      this.#droppedDecisions += 1;
    }

    this.#decisions.push(decision);

    if (trace) {
      if (trace.decisions.length === this.#maxEvents) {
        trace.decisions.shift();
      }

      trace.decisions.push(decision);
    }

    for (const listener of this.#decisionListeners) {
      try {
        listener(decision);
      } catch {
        // Diagnostics are observational and must never affect lifecycle work.
      }
    }

    return decision;
  }

  setInstances(instances: readonly ModuleInstanceSnapshot[]): void {
    this.#instances = Object.freeze([...instances]);
  }

  subscribe(listener: (event: RuntimeEvent) => void): () => void {
    if (typeof listener !== 'function') {
      throw new TypeError('diagnostics listener must be a function');
    }

    this.#listeners.add(listener);

    return () => this.#listeners.delete(listener);
  }

  subscribeDecisions(listener: (decision: RuntimeDecision) => void): () => void {
    if (typeof listener !== 'function') {
      throw new TypeError('diagnostics decision listener must be a function');
    }

    this.#decisionListeners.add(listener);

    return () => this.#decisionListeners.delete(listener);
  }

  events(): readonly RuntimeEvent[] {
    return Object.freeze([...this.#events]);
  }

  decisions(): readonly RuntimeDecision[] {
    return Object.freeze([...this.#decisions]);
  }

  snapshot(): RuntimeSnapshot {
    return Object.freeze({
      runtimeId: this.#runtimeId,
      sequence: this.#sequence,
      capturedAt: this.#now(),
      droppedEvents: this.#droppedEvents,
      droppedDecisions: this.#droppedDecisions,
      instances: this.#instances,
    });
  }

  inspect(moduleId: ModuleId): readonly ModuleInstanceSnapshot[] {
    return Object.freeze(this.#instances.filter((instance) => instance.moduleId === moduleId));
  }

  getTrace(traceId: string): RuntimeTrace | undefined {
    const trace = this.#traces.get(traceId);

    if (!trace) {
      return undefined;
    }

    return Object.freeze({
      runtimeId: this.#runtimeId,
      traceId,
      complete: trace.complete,
      events: Object.freeze([...trace.events]),
      decisions: Object.freeze([...trace.decisions]),
    });
  }

  #pruneTraces(): void {
    while (this.#traces.size > this.#maxTraces) {
      const oldest = this.#traces.keys().next().value as string | undefined;

      if (oldest === undefined) {
        return;
      }

      this.#traces.delete(oldest);
    }
  }
}
