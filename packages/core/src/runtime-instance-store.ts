import type { ModuleId } from '@federated-module-runtime/contracts';
import type { RuntimeInstanceRecord } from './runtime-record-lifecycle.js';

/** Owns active/retired generation records and their cancellation/ownership indexes. */
export class RuntimeInstanceStore {
  readonly #active = new Map<ModuleId, RuntimeInstanceRecord>();
  readonly #retired = new Map<ModuleId, RuntimeInstanceRecord[]>();
  readonly #generations = new Map<ModuleId, number>();
  readonly #controllers = new Map<ModuleId, AbortController>();
  readonly #replacementControllers = new Map<ModuleId, AbortController>();
  readonly #disposeRequested = new Set<ModuleId>();

  getActive(moduleId: ModuleId): RuntimeInstanceRecord | undefined {
    return this.#active.get(moduleId);
  }

  setActive(moduleId: ModuleId, record: RuntimeInstanceRecord): void {
    this.#active.set(moduleId, record);
  }

  deleteActive(moduleId: ModuleId): void {
    this.#active.delete(moduleId);
  }

  activeValues(): IterableIterator<RuntimeInstanceRecord> {
    return this.#active.values();
  }

  activeKeys(): IterableIterator<ModuleId> {
    return this.#active.keys();
  }

  getRetired(moduleId: ModuleId): RuntimeInstanceRecord[] | undefined {
    return this.#retired.get(moduleId);
  }

  setRetired(moduleId: ModuleId, records: RuntimeInstanceRecord[] | undefined): void {
    if (records === undefined || records.length === 0) {
      this.#retired.delete(moduleId);
    } else {
      this.#retired.set(moduleId, records);
    }
  }

  retiredValues(): IterableIterator<RuntimeInstanceRecord[]> {
    return this.#retired.values();
  }

  retiredKeys(): IterableIterator<ModuleId> {
    return this.#retired.keys();
  }

  nextGeneration(moduleId: ModuleId, fallback = 0): number {
    const generation = (this.#generations.get(moduleId) ?? fallback) + 1;

    this.#generations.set(moduleId, generation);

    return generation;
  }

  setGeneration(moduleId: ModuleId, generation: number): void {
    this.#generations.set(moduleId, generation);
  }

  getController(moduleId: ModuleId): AbortController | undefined {
    return this.#controllers.get(moduleId);
  }

  setController(moduleId: ModuleId, controller: AbortController): void {
    this.#controllers.set(moduleId, controller);
  }

  deleteControllerIfCurrent(moduleId: ModuleId, controller: AbortController): void {
    if (this.#controllers.get(moduleId) === controller) {
      this.#controllers.delete(moduleId);
    }
  }

  controllers(): IterableIterator<AbortController> {
    return this.#controllers.values();
  }

  getReplacementController(moduleId: ModuleId): AbortController | undefined {
    return this.#replacementControllers.get(moduleId);
  }

  setReplacementController(moduleId: ModuleId, controller: AbortController): void {
    this.#replacementControllers.set(moduleId, controller);
  }

  deleteReplacementControllerIfCurrent(moduleId: ModuleId, controller: AbortController): void {
    if (this.#replacementControllers.get(moduleId) === controller) {
      this.#replacementControllers.delete(moduleId);
    }
  }

  replacementControllers(): IterableIterator<AbortController> {
    return this.#replacementControllers.values();
  }

  requestDisposal(moduleId: ModuleId): void {
    this.#disposeRequested.add(moduleId);
  }

  clearDisposalRequest(moduleId: ModuleId): void {
    this.#disposeRequested.delete(moduleId);
  }

  isDisposalRequested(moduleId: ModuleId): boolean {
    return this.#disposeRequested.has(moduleId);
  }
}
