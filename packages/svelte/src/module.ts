import type { ModuleInstance, RuntimeContext } from '@federated-module-runtime/contracts';
import type { Component, flushSync, mount, unmount } from 'svelte';

export interface SvelteModuleAdapterOptions {
  /** Unique registry identity when multiple Svelte runtimes are registered. */
  readonly id?: string;
  /** The Svelte runtime paired with this adapter's module generations. */
  readonly runtime: {
    readonly flushSync: typeof flushSync;
    readonly mount: typeof mount;
    readonly unmount: typeof unmount;
  };
}

export type SvelteComponentDefinition = Component<never>;

export interface SvelteModuleInstance extends ModuleInstance {
  /** Returns this generation's compiled Svelte 5 root component. Must be synchronous. */
  getComponent(context: RuntimeContext): SvelteComponentDefinition;
  /** Returns root component props. Omit when the component has no required props. */
  getProps?(context: RuntimeContext): Record<string, unknown>;
  /** Returns an isolated root context map for Svelte getContext() calls. */
  getContext?(context: RuntimeContext): Map<unknown, unknown>;
}

export type SvelteModuleFactory = (
  context: RuntimeContext,
) => SvelteModuleInstance | Promise<SvelteModuleInstance>;

export interface SvelteModuleNamespace {
  readonly createFMRModule: SvelteModuleFactory;
}
