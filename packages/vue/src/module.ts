import type { ModuleInstance, RuntimeContext } from '@federated-module-runtime/contracts';
import type { App, Component } from 'vue';

export interface VueModuleAdapterOptions {
  /** Unique registry identity when multiple Vue runtimes are registered. */
  readonly id?: string;
  /** The Vue runtime paired with this adapter's module generations. */
  readonly runtime: { readonly createApp: (...args: never[]) => unknown };
}

export interface VueModuleInstance extends ModuleInstance {
  /** Configure this generation's isolated Vue app (plugins, providers and app-level config). */
  configureApp?(app: App, context: RuntimeContext): void;
  /** Returns the Vue root component for this module generation. Must be synchronous. */
  getRootComponent(context: RuntimeContext): Component;
}

export type VueModuleFactory = (
  context: RuntimeContext,
) => VueModuleInstance | Promise<VueModuleInstance>;

export interface VueModuleNamespace {
  readonly createFMRModule: VueModuleFactory;
}
