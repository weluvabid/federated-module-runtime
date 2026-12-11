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

type SvelteUnmount = SvelteModuleAdapterOptions['runtime']['unmount'];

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

interface SvelteMountRecord {
  readonly target: Element;
  readonly container: HTMLDivElement;
  readonly component: unknown;
  readonly runtime: SvelteModuleAdapterOptions['runtime'];
  unmounted: boolean;
  unmountPromise: Promise<void> | undefined;
  state: 'prepared' | 'mounted' | 'retired' | 'aborted' | 'released';
}

const ownedContainers = new WeakMap<Element, SvelteMountRecord>();
const mountRecords = new WeakSet<SvelteMountRecord>();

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

function isThenable(value: unknown): boolean {
  return isObject(value) && typeof value['then'] === 'function';
}

function asRecord(token: { readonly value: unknown }, kind: string): SvelteMountRecord {
  if (!isObject(token.value) || !mountRecords.has(token.value as unknown as SvelteMountRecord)) {
    throw new TypeError(`${kind} token is invalid`);
  }

  return token.value as unknown as SvelteMountRecord;
}

function assertPrepared(token: PreparedMount): SvelteMountRecord {
  const record = asRecord(token, 'prepared mount');

  if (
    record.state !== 'prepared' ||
    ownedContainers.get(record.container) !== record ||
    record.container.parentNode !== null
  ) {
    throw new TypeError('prepared Svelte mount is no longer owned or is not detached');
  }

  return record;
}

function assertMounted(handle: MountedHandle): SvelteMountRecord {
  const record = asRecord(handle, 'mounted handle');

  if (record.state !== 'mounted' && record.state !== 'retired' && record.state !== 'released') {
    throw new TypeError('mounted Svelte handle is no longer owned');
  }

  return record;
}

async function unmountRecord(record: SvelteMountRecord): Promise<void> {
  if (record.unmounted) {
    return;
  }

  let pending = record.unmountPromise;

  if (pending === undefined) {
    pending = Promise.resolve()
      .then(() =>
        record.runtime.unmount(record.component as Parameters<SvelteUnmount>[0], { outro: false }),
      )
      .then(() => {
        record.unmounted = true;
      });

    record.unmountPromise = pending;
  }

  try {
    await pending;
  } catch (error) {
    if (record.unmountPromise === pending) {
      record.unmountPromise = undefined;
    }

    throw error;
  }
}

/**
 * Creates a Svelte 5 DOM adapter.
 *
 * The loaded namespace must export `createFMRModule(context)`. Its instance implements the
 * ordinary FMR lifecycle contract and returns a compiled Svelte 5 component from
 * `getComponent(context)`.
 */
export function createSvelteModuleAdapter(options: SvelteModuleAdapterOptions): ModuleAdapter {
  if (
    !isObject(options) ||
    !isObject(options['runtime']) ||
    typeof options['runtime']['mount'] !== 'function' ||
    typeof options['runtime']['unmount'] !== 'function' ||
    typeof options['runtime']['flushSync'] !== 'function'
  ) {
    throw new TypeError(
      'Svelte adapter requires a Svelte runtime with mount(), unmount() and flushSync()',
    );
  }

  const id = options.id ?? 'svelte-dom';

  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new TypeError('Svelte adapter id must be a non-empty string');
  }

  return {
    id,
    contractVersion: 1,
    capabilities: Object.freeze({ mount: true, atomicReplacement: true }),

    async instantiate(loaded: LoadedModule, context: RuntimeContext): Promise<ModuleInstance> {
      if (!isObject(loaded.value)) {
        throw new TypeError('Svelte module namespace must be an object');
      }

      const factory = loaded.value['createFMRModule'];

      if (typeof factory !== 'function') {
        throw new TypeError('Svelte module must export createFMRModule(context)');
      }

      const instance: unknown = await (factory as SvelteModuleFactory).call(loaded.value, context);

      if (
        !isObject(instance) ||
        typeof instance['initialize'] !== 'function' ||
        typeof instance['dispose'] !== 'function' ||
        typeof instance['getComponent'] !== 'function' ||
        (instance['getProps'] !== undefined && typeof instance['getProps'] !== 'function') ||
        (instance['getContext'] !== undefined && typeof instance['getContext'] !== 'function')
      ) {
        throw new TypeError(
          'createFMRModule() must return an FMR lifecycle instance with getComponent(context)',
        );
      }

      return instance as unknown as SvelteModuleInstance;
    },

    async prepareMount(
      instance: ModuleInstance,
      target: MountTarget,
      context: RuntimeContext,
    ): Promise<PreparedMount> {
      if (!isElement(target.value)) {
        throw new TypeError('Svelte mount target must be a DOM Element');
      }

      if (target.value.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
        throw new TypeError('Svelte mount target must be an HTML Element');
      }

      const moduleInstance = instance as Partial<SvelteModuleInstance>;
      const getComponent = moduleInstance.getComponent;

      if (typeof getComponent !== 'function') {
        throw new TypeError('Svelte module instance must implement getComponent()');
      }

      const component: unknown = getComponent.call(instance, context);

      if (typeof component !== 'function') {
        throw new TypeError('getComponent() must return a compiled Svelte 5 component');
      }

      const getProps = moduleInstance.getProps;
      const props: unknown = getProps === undefined ? {} : getProps.call(instance, context);

      if (!isObject(props) || Array.isArray(props) || isThenable(props)) {
        throw new TypeError('getProps() must synchronously return a props object');
      }

      const getContext = moduleInstance.getContext;
      const suppliedContext: unknown =
        getContext === undefined ? new Map() : getContext.call(instance, context);

      if (!(suppliedContext instanceof Map)) {
        throw new TypeError('getContext() must synchronously return a Map');
      }

      const container = target.value.ownerDocument.createElement('div');

      container.dataset['fmrSvelteRoot'] = '';

      let componentInstance: unknown;

      try {
        componentInstance = options.runtime.mount(component as Component<Record<string, unknown>>, {
          target: container,
          props,
          context: new Map(suppliedContext),
          intro: false,
        });
        options.runtime.flushSync();
      } catch (error) {
        if (componentInstance !== undefined) {
          try {
            await options.runtime.unmount(componentInstance as Parameters<SvelteUnmount>[0], {
              outro: false,
            });
          } catch (cleanupError) {
            throw new AggregateError(
              [error, cleanupError],
              'Svelte mount failed and its detached component could not be unmounted',
            );
          }
        }

        throw error;
      }

      const record: SvelteMountRecord = {
        target: target.value,
        container,
        component: componentInstance,
        runtime: options.runtime,
        unmounted: false,
        unmountPromise: undefined,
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
        throw new TypeError('previous Svelte mount must be active in the same DOM target');
      }

      if (old.container.parentNode !== old.target) {
        throw new TypeError('previous Svelte root is no longer a child of its mount target');
      }

      if (next.container.parentNode !== null) {
        throw new TypeError('replacement Svelte root must remain detached until commit');
      }

      next.target.replaceChild(next.container, old.container);
      old.state = 'retired';
      next.state = 'mounted';

      return Object.freeze({
        active: Object.freeze({ value: next }),
        retired: previous,
      });
    },

    async abortMount(prepared: PreparedMount, _context: RuntimeContext): Promise<void> {
      const record = asRecord(prepared, 'prepared mount');

      if (record.state === 'aborted' || record.state === 'released') {
        return;
      }

      if (
        record.state !== 'prepared' ||
        ownedContainers.get(record.container) !== record ||
        record.container.parentNode !== null
      ) {
        throw new TypeError('only an owned, detached prepared Svelte mount can be aborted');
      }

      await unmountRecord(record);

      if (record.container.parentNode !== null) {
        throw new TypeError('prepared Svelte root was attached outside the adapter during abort');
      }

      record.state = 'aborted';
      ownedContainers.delete(record.container);
    },

    async releaseMount(mounted: MountedHandle, _context: RuntimeContext): Promise<void> {
      const record = assertMounted(mounted);

      if (record.state === 'released') {
        return;
      }

      if (record.container.parentNode !== null && record.container.parentNode !== record.target) {
        throw new TypeError('Svelte root was moved outside its original mount target');
      }

      await unmountRecord(record);

      if (record.container.parentNode === record.target) {
        record.target.removeChild(record.container);
      } else if (record.container.parentNode !== null) {
        throw new TypeError('Svelte root was moved outside its original mount target');
      }

      record.state = 'released';
      ownedContainers.delete(record.container);
    },
  };
}
