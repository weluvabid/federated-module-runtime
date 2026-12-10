import type {
  RuntimeError,
  RuntimeErrorCode,
  RuntimeErrorOrigin,
} from '@federated-module-runtime/contracts';

export interface RuntimeErrorOptions {
  readonly code: RuntimeErrorCode;
  readonly origin: RuntimeErrorOrigin;
  readonly message: string;
  readonly moduleId?: string;
  readonly phase?: string;
  readonly retryable?: boolean;
  readonly cause?: unknown;
}

/** A normalized FMR failure with its original cause retained for diagnostics. */
export class FMRRuntimeError extends Error implements RuntimeError {
  readonly code: RuntimeErrorCode;
  readonly origin: RuntimeErrorOrigin;
  readonly moduleId?: string;
  readonly phase?: string;
  readonly retryable: boolean;
  override readonly cause?: unknown;

  constructor(options: RuntimeErrorOptions) {
    super(options.message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'FMRRuntimeError';
    this.code = options.code;
    this.origin = options.origin;

    if (options.moduleId !== undefined) {
      this.moduleId = options.moduleId;
    }

    if (options.phase !== undefined) {
      this.phase = options.phase;
    }

    this.retryable = options.retryable ?? false;

    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }

  toRuntimeError(): RuntimeError {
    return Object.freeze({
      code: this.code,
      origin: this.origin,
      message: this.message,
      ...(this.moduleId === undefined ? {} : { moduleId: this.moduleId }),
      ...(this.phase === undefined ? {} : { phase: this.phase }),
      ...(this.cause === undefined ? {} : { cause: this.cause }),
      retryable: this.retryable,
    });
  }
}

export function invalidManifest(message: string, cause?: unknown): FMRRuntimeError {
  return new FMRRuntimeError({
    code: 'INVALID_MANIFEST',
    origin: 'registry',
    message,
    ...(cause === undefined ? {} : { cause }),
  });
}
