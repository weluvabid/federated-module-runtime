import { describe, expect, it, vi } from 'vitest';
import { RuntimeDiagnosticsStore } from '../src/diagnostics.js';

describe('RuntimeDiagnosticsStore decisions', () => {
  it('retains a bounded decision window and publishes decisions to subscribers', () => {
    const store = new RuntimeDiagnosticsStore({
      runtimeId: 'runtime-1',
      maxEvents: 2,
      maxTraces: 2,
      now: () => 100,
    });
    const observed: number[] = [];
    const unsubscribe = store.subscribeDecisions((decision) => {
      observed.push(decision.sequence);
    });

    store.beginTrace('trace-1');

    for (let index = 0; index < 3; index += 1) {
      store.decide({
        traceId: 'trace-1',
        operationId: `operation-${index}`,
        subject: `module:${index}`,
        outcome: 'selected',
        reason: 'test',
      });
    }

    expect(observed).toEqual([1, 2, 3]);
    expect(store.decisions().map((decision) => decision.sequence)).toEqual([2, 3]);
    expect(store.snapshot().droppedDecisions).toBe(1);
    expect(store.getTrace('trace-1')?.decisions.map((decision) => decision.sequence)).toEqual([
      2, 3,
    ]);

    unsubscribe();
    store.decide({
      traceId: 'trace-1',
      operationId: 'operation-4',
      subject: 'module:4',
      outcome: 'selected',
      reason: 'test',
    });
    expect(observed).toEqual([1, 2, 3]);
  });

  it('isolates decision listener failures from diagnostics publication', () => {
    const store = new RuntimeDiagnosticsStore({
      runtimeId: 'runtime-1',
      maxEvents: 2,
      maxTraces: 2,
      now: () => 100,
    });
    const healthyListener = vi.fn();

    store.subscribeDecisions(() => {
      throw new Error('observer failed');
    });
    store.subscribeDecisions(healthyListener);

    expect(() =>
      store.decide({
        traceId: 'trace-1',
        operationId: 'operation-1',
        subject: 'module:app',
        outcome: 'selected',
        reason: 'test',
      }),
    ).not.toThrow();
    expect(healthyListener).toHaveBeenCalledOnce();
    expect(store.decisions()).toHaveLength(1);
  });
});
