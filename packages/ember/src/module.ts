import type { ModuleInstance, RuntimeContext } from '@federated-module-runtime/contracts';

export interface EmberDestroyable {
  destroy(): unknown;
  readonly isDestroyed?: boolean;
}

export type EmberApplicationInstance = EmberDestroyable;

export interface EmberVisitOptions {
  readonly location: 'none';
  readonly rootElement: HTMLElement;
}

export interface EmberApplication extends EmberDestroyable {
  visit(url: string, options: EmberVisitOptions): PromiseLike<EmberApplicationInstance>;
}

export interface EmberModuleInstance extends ModuleInstance {
  /** Returns an isolated Ember Application created with `{ autoboot: false }`. */
  getApplication(context: RuntimeContext): EmberApplication;
  /** Optional initial route. Defaults to `/`. Must return synchronously. */
  getURL?(context: RuntimeContext): string;
}

export type EmberModuleFactory = (
  context: RuntimeContext,
) => EmberModuleInstance | Promise<EmberModuleInstance>;

export interface EmberModuleNamespace {
  readonly createFMRModule: EmberModuleFactory;
}

export interface EmberModuleAdapterOptions {
  /** Unique registry identity when multiple Ember runtime integrations are registered. */
  readonly id?: string;
  /**
   * Runs Ember destruction inside its run loop. Pass `run` from `@ember/runloop`.
   * Ember schedules object destruction at the end of a run loop.
   */
  readonly run: (callback: () => void) => unknown;
}
