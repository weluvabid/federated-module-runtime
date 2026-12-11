import { Mutex } from 'async-mutex';
import type { ModuleId } from '@federated-module-runtime/contracts';

interface MutexEntry {
  readonly mutex: Mutex;
  references: number;
}

export interface RuntimeConcurrencyOptions {
  readonly runtimeId: string;
  readonly createError: (message: string) => Error;
}

/** Owns operation admission, per-module exclusion, and the shutdown quiescence barrier. */
export class RuntimeConcurrencyCoordinator {
  readonly #runtimeId: string;
  readonly #createError: (message: string) => Error;
  readonly #mutexes = new Map<ModuleId, MutexEntry>();
  #state: 'open' | 'closing' | 'closed' = 'open';
  #activeOperations = 0;
  #quiescenceResolver: (() => void) | undefined;

  constructor(options: RuntimeConcurrencyOptions) {
    this.#runtimeId = options.runtimeId;
    this.#createError = options.createError;
  }

  get state(): 'open' | 'closing' | 'closed' {
    return this.#state;
  }

  beginShutdown(): void {
    if (this.#state === 'open') {
      this.#state = 'closing';
    }
  }

  completeShutdown(): void {
    this.#state = 'closed';
  }

  enterOperation(allowAfterShutdown = false): () => void {
    if (this.#state !== 'open' && !(allowAfterShutdown && this.#state === 'closed')) {
      throw this.#createError(
        `runtime '${this.#runtimeId}' is ${this.#state} and does not accept new operations`,
      );
    }

    this.#activeOperations += 1;
    let left = false;

    return () => {
      if (left) {
        return;
      }

      left = true;
      this.#activeOperations -= 1;

      if (this.#activeOperations === 0) {
        this.#quiescenceResolver?.();
        this.#quiescenceResolver = undefined;
      }
    };
  }

  waitForQuiescence(): Promise<void> {
    if (this.#activeOperations === 0) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      this.#quiescenceResolver = resolve;
    });
  }

  async withModuleLock<T>(moduleId: ModuleId, operation: () => Promise<T>): Promise<T> {
    let entry = this.#mutexes.get(moduleId);

    if (entry === undefined) {
      entry = { mutex: new Mutex(), references: 0 };
      this.#mutexes.set(moduleId, entry);
    }

    entry.references += 1;

    try {
      return await entry.mutex.runExclusive(operation);
    } finally {
      entry.references -= 1;

      if (
        entry.references === 0 &&
        !entry.mutex.isLocked() &&
        this.#mutexes.get(moduleId) === entry
      ) {
        this.#mutexes.delete(moduleId);
      }
    }
  }
}
