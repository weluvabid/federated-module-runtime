import type {
  ResourceCleanupContext,
  ResourceDisposalReport,
  ResourceScope,
} from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from './errors.js';

interface CleanupEntry {
  readonly id: string;
  readonly cleanup: (context: ResourceCleanupContext) => void | Promise<void>;
}

let scopeSequence = 0;

/** FMR resource ownership with deterministic reverse-order, idempotent disposal. */
export class ModuleResourceScope implements ResourceScope {
  #entries: CleanupEntry[] = [];
  #disposed = false;
  #disposal: Promise<ResourceDisposalReport> | undefined;
  #sequence = 0;
  readonly #prefix: string;

  constructor() {
    this.#prefix = `scope-${++scopeSequence}`;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  add(cleanup: (context: ResourceCleanupContext) => void | Promise<void>): string {
    if (this.#disposed) {
      throw new FMRRuntimeError({
        code: 'RESOURCE_SCOPE_DISPOSED',
        origin: 'resource',
        message: 'cannot register a cleanup after the resource scope has been disposed',
      });
    }

    if (typeof cleanup !== 'function') {
      throw new TypeError('resource cleanup must be a function');
    }

    const id = `${this.#prefix}:${++this.#sequence}`;

    this.#entries.push({ id, cleanup });

    return id;
  }

  child(): ResourceScope {
    if (this.#disposed) {
      throw new FMRRuntimeError({
        code: 'RESOURCE_SCOPE_DISPOSED',
        origin: 'resource',
        message: 'cannot create a child after the resource scope has been disposed',
      });
    }

    const child = new ModuleResourceScope();

    this.add(async (context) => {
      const report = await child.dispose(context);

      if (report.failures.length > 0) {
        throw new AggregateError(
          report.failures.map((failure) => failure.error.cause ?? failure.error),
          `child resource scope had ${report.failures.length} cleanup failure(s)`,
        );
      }
    });

    return child;
  }

  dispose(context: ResourceCleanupContext): Promise<ResourceDisposalReport> {
    if (this.#disposal) {
      return this.#disposal;
    }

    this.#disposed = true;
    const entries = this.#entries.splice(0).reverse();

    this.#disposal = this.#runDisposal(entries, context);

    return this.#disposal;
  }

  async #runDisposal(
    entries: readonly CleanupEntry[],
    context: ResourceCleanupContext,
  ): Promise<ResourceDisposalReport> {
    const failures: ResourceDisposalReport['failures'][number][] = [];
    let disposed = 0;

    for (const entry of entries) {
      try {
        await entry.cleanup(context);
        disposed += 1;
      } catch (cause) {
        const error = new FMRRuntimeError({
          code: 'DISPOSAL_FAILED',
          origin: 'resource',
          moduleId: context.moduleId,
          message: `resource cleanup '${entry.id}' failed`,
          cause,
        }).toRuntimeError();

        failures.push(Object.freeze({ resourceId: entry.id, error }));
      }
    }

    return Object.freeze({
      attempted: entries.length,
      disposed,
      failures: Object.freeze(failures),
    });
  }
}
