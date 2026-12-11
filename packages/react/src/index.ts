import type {
  LoadedModule,
  ModuleAdapter,
  ModuleInstance,
  MountedHandle,
  MountCommitResult,
  MountTarget,
  PreparedMount,
  RuntimeContext,
} from '@federated-module-runtime/contracts';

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

interface ReactRootHandle {
  unmount(): void;
}

interface ReactMountRecord {
  readonly target: Element;
  readonly container: HTMLDivElement;
  readonly root: ReactRootHandle;
  unmounted: boolean;
  state: 'prepared' | 'mounted' | 'retired' | 'aborted' | 'released';
}

const ownedContainers = new WeakMap<Element, ReactMountRecord>();
const mountRecords = new WeakSet<ReactMountRecord>();

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isElement(value: unknown): value is Element {
  if (!isObject(value)) {
    return false;
  }

  return (
    value['nodeType'] === 1 &&
    isObject(value['ownerDocument']) &&
    typeof value['appendChild'] === 'function' &&
    typeof value['replaceChild'] === 'function' &&
    typeof value['removeChild'] === 'function'
  );
}

function asRecord(token: { readonly value: unknown }, kind: string): ReactMountRecord {
  if (!isObject(token.value) || !mountRecords.has(token.value as unknown as ReactMountRecord)) {
    throw new TypeError(`${kind} token is invalid`);
  }

  return token.value as unknown as ReactMountRecord;
}

function assertPrepared(token: PreparedMount): ReactMountRecord {
  const record = asRecord(token, 'prepared mount');

  if (
    record.state !== 'prepared' ||
    ownedContainers.get(record.container) !== record ||
    record.container.parentNode !== null
  ) {
    throw new TypeError('prepared React mount is no longer owned or is not detached');
  }

  return record;
}

function assertMounted(handle: MountedHandle): ReactMountRecord {
  const record = asRecord(handle, 'mounted handle');

  if (record.state !== 'mounted' && record.state !== 'retired' && record.state !== 'released') {
    throw new TypeError('mounted React handle is no longer owned');
  }

  return record;
}

function unmount(record: ReactMountRecord): void {
  if (!record.unmounted) {
    record.root.unmount();
    record.unmounted = true;
  }
}

/**
 * Creates a React DOM adapter.
 *
 * The loaded namespace must export `createFMRModule(context)`. Its instance implements the
 * ordinary FMR lifecycle contract and returns a React tree from `render(context)`.
 */
export function createReactModuleAdapter<TNode = unknown>(
  options: ReactModuleAdapterOptions<TNode>,
): ModuleAdapter {
  if (
    !isObject(options) ||
    !isObject(options.runtime) ||
    typeof options.runtime['createRoot'] !== 'function' ||
    typeof options.runtime['flushSync'] !== 'function'
  ) {
    throw new TypeError('React adapter requires a matching React DOM runtime');
  }

  const id = options.id ?? 'react-dom';

  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new TypeError('React adapter id must be a non-empty string');
  }

  const renderer = options.runtime;

  return {
    id,
    contractVersion: 1,
    capabilities: Object.freeze({ mount: true, atomicReplacement: true }),

    async instantiate(loaded: LoadedModule, context: RuntimeContext): Promise<ModuleInstance> {
      if (!isObject(loaded.value)) {
        throw new TypeError('React module namespace must be an object');
      }

      const factory = loaded.value['createFMRModule'];

      if (typeof factory !== 'function') {
        throw new TypeError('React module must export createFMRModule(context)');
      }

      const instance: unknown = await (factory as ReactModuleFactory<TNode>).call(
        loaded.value,
        context,
      );

      if (
        !isObject(instance) ||
        typeof instance['initialize'] !== 'function' ||
        typeof instance['dispose'] !== 'function' ||
        typeof instance['render'] !== 'function'
      ) {
        throw new TypeError(
          'createFMRModule() must return an FMR lifecycle instance with render(context)',
        );
      }

      return instance as unknown as ReactModuleInstance<TNode>;
    },

    async prepareMount(
      instance: ModuleInstance,
      target: MountTarget,
      context: RuntimeContext,
    ): Promise<PreparedMount> {
      if (!isElement(target.value)) {
        throw new TypeError('React mount target must be a DOM Element');
      }

      if (target.value.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
        throw new TypeError('React mount target must be an HTML Element');
      }

      if (typeof (instance as Partial<ReactModuleInstance>).render !== 'function') {
        throw new TypeError('React module instance must implement render()');
      }

      const container = target.value.ownerDocument.createElement('div');

      container.dataset['fmrReactRoot'] = '';
      const root = renderer.createRoot(container);

      try {
        renderer.flushSync(() => {
          root.render((instance as ReactModuleInstance<TNode>).render(context));
        });
      } catch (error) {
        try {
          unmount({
            target: target.value,
            container,
            root,
            unmounted: false,
            state: 'prepared',
          });
        } catch (cleanupError) {
          throw new AggregateError(
            [error, cleanupError],
            'React render failed and its detached root could not be unmounted',
          );
        }

        throw error;
      }

      const record: ReactMountRecord = {
        target: target.value,
        container,
        root,
        unmounted: false,
        state: 'prepared',
      };

      ownedContainers.set(container, record);
      mountRecords.add(record);

      return Object.freeze({ value: record });
    },

    commitMount(
      prepared: PreparedMount,
      previous: MountedHandle | undefined,
      _context: RuntimeContext,
    ): MountCommitResult {
      const next = assertPrepared(prepared);

      if (previous === undefined) {
        next.target.appendChild(next.container);
        next.state = 'mounted';

        return Object.freeze({ active: Object.freeze({ value: next }) });
      }

      const old = assertMounted(previous);

      if (old.state !== 'mounted' || old.target !== next.target) {
        throw new TypeError('previous React mount must be active in the same DOM target');
      }

      if (old.container.parentNode !== old.target) {
        throw new TypeError('previous React root is no longer a child of its mount target');
      }

      if (next.container.parentNode !== null) {
        throw new TypeError('replacement React root must remain detached until commit');
      }

      next.target.replaceChild(next.container, old.container);
      old.state = 'retired';
      next.state = 'mounted';

      return Object.freeze({
        active: Object.freeze({ value: next }),
        retired: previous,
      });
    },

    abortMount(prepared: PreparedMount, _context: RuntimeContext): void {
      const record = asRecord(prepared, 'prepared mount');

      if (record.state === 'aborted' || record.state === 'released') {
        return;
      }

      if (
        record.state !== 'prepared' ||
        ownedContainers.get(record.container) !== record ||
        record.container.parentNode !== null
      ) {
        throw new TypeError('only an owned, detached prepared React mount can be aborted');
      }

      unmount(record);

      if (record.container.parentNode !== null) {
        throw new TypeError('prepared React root was attached outside the adapter during abort');
      }

      record.state = 'aborted';
      ownedContainers.delete(record.container);
    },

    releaseMount(mounted: MountedHandle, _context: RuntimeContext): void {
      const record = assertMounted(mounted);

      if (record.state === 'released') {
        return;
      }

      if (record.container.parentNode !== null && record.container.parentNode !== record.target) {
        throw new TypeError('React root was moved outside its original mount target');
      }

      unmount(record);

      if (record.container.parentNode === record.target) {
        record.target.removeChild(record.container);
      } else if (record.container.parentNode !== null) {
        throw new TypeError('React root was moved outside its original mount target');
      }

      record.state = 'released';
      ownedContainers.delete(record.container);
    },
  };
}
