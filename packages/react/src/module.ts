import type { ModuleInstance, RuntimeContext } from '@federated-module-runtime/contracts';

export interface ReactModuleInstance<TNode = unknown> extends ModuleInstance {
  /** Returns the React tree for this module generation. Must be synchronous and render-pure. */
  render(context: RuntimeContext): TNode;
}

export interface ReactDOMRoot<TNode = unknown> {
  render(children: TNode): void;
  unmount(): void;
}

/**
 * The renderer runtime must come from the same application dependency graph as the module's
 * React imports. This keeps React and React DOM paired without imposing a host-wide singleton.
 */
export interface ReactDOMRuntime<TNode = unknown> {
  createRoot(container: Element): ReactDOMRoot<TNode>;
  flushSync<T>(callback: () => T): T;
}

export interface ReactModuleAdapterOptions<TNode = unknown> {
  /** Distinguishes adapters backed by different independently bundled React runtimes. */
  readonly id?: string;
  readonly runtime: ReactDOMRuntime<TNode>;
}

export type ReactModuleFactory<TNode = unknown> = (
  context: RuntimeContext,
) => ReactModuleInstance<TNode> | Promise<ReactModuleInstance<TNode>>;

export interface ReactModuleNamespace<TNode = unknown> {
  readonly createFMRModule: ReactModuleFactory<TNode>;
}
