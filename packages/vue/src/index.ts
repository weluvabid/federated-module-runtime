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

interface VueMountRecord {
  readonly target: Element;
  readonly container: HTMLDivElement;
  readonly app: App;
  unmounted: boolean;
  state: 'prepared' | 'mounted' | 'retired' | 'aborted' | 'released';
}

const ownedContainers = new WeakMap<Element, VueMountRecord>();
const mountRecords = new WeakSet<VueMountRecord>();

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

function asRecord(token: { readonly value: unknown }, kind: string): VueMountRecord {
  if (!isObject(token.value) || !mountRecords.has(token.value as unknown as VueMountRecord)) {
    throw new TypeError(`${kind} token is invalid`);
  }

  return token.value as unknown as VueMountRecord;
}

function assertPrepared(token: PreparedMount): VueMountRecord {
  const record = asRecord(token, 'prepared mount');

  if (
    record.state !== 'prepared' ||
    ownedContainers.get(record.container) !== record ||
    record.container.parentNode !== null
  ) {
    throw new TypeError('prepared Vue mount is no longer owned or is not detached');
  }

  return record;
}

function assertMounted(handle: MountedHandle): VueMountRecord {
  const record = asRecord(handle, 'mounted handle');

  if (record.state !== 'mounted' && record.state !== 'retired' && record.state !== 'released') {
    throw new TypeError('mounted Vue handle is no longer owned');
  }

  return record;
}

function unmount(record: VueMountRecord): void {
  if (!record.unmounted) {
    record.app.unmount();
    record.unmounted = true;
  }
}

/**
 * Creates a Vue 3 DOM adapter.
 *
 * The loaded namespace must export `createFMRModule(context)`. Its instance implements the
 * ordinary FMR lifecycle contract and returns a Vue root component from
 * `getRootComponent(context)`.
 */
export function createVueModuleAdapter(options: VueModuleAdapterOptions): ModuleAdapter {
  if (
    !isObject(options) ||
    !isObject(options['runtime']) ||
    typeof options['runtime']['createApp'] !== 'function'
  ) {
    throw new TypeError('Vue adapter requires a Vue runtime with createApp()');
  }

  const id = options.id ?? 'vue-dom';

  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new TypeError('Vue adapter id must be a non-empty string');
  }

  const createApp = options.runtime.createApp;

  return {
    id,
    contractVersion: 1,
    capabilities: Object.freeze({ mount: true, atomicReplacement: true }),

    async instantiate(loaded: LoadedModule, context: RuntimeContext): Promise<ModuleInstance> {
      if (!isObject(loaded.value)) {
        throw new TypeError('Vue module namespace must be an object');
      }

      const factory = loaded.value['createFMRModule'];

      if (typeof factory !== 'function') {
        throw new TypeError('Vue module must export createFMRModule(context)');
      }

      const instance: unknown = await (factory as VueModuleFactory).call(loaded.value, context);

      if (
        !isObject(instance) ||
        typeof instance['initialize'] !== 'function' ||
        typeof instance['dispose'] !== 'function' ||
        (instance['configureApp'] !== undefined &&
          typeof instance['configureApp'] !== 'function') ||
        typeof instance['getRootComponent'] !== 'function'
      ) {
        throw new TypeError(
          'createFMRModule() must return an FMR lifecycle instance with getRootComponent(context)',
        );
      }

      return instance as unknown as VueModuleInstance;
    },

    async prepareMount(
      instance: ModuleInstance,
      target: MountTarget,
      context: RuntimeContext,
    ): Promise<PreparedMount> {
      if (!isElement(target.value)) {
        throw new TypeError('Vue mount target must be a DOM Element');
      }

      if (target.value.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
        throw new TypeError('Vue mount target must be an HTML Element');
      }

      const getRootComponent = (instance as Partial<VueModuleInstance>).getRootComponent;

      if (typeof getRootComponent !== 'function') {
        throw new TypeError('Vue module instance must implement getRootComponent()');
      }

      const component = getRootComponent.call(instance, context);

      if (
        (typeof component !== 'object' && typeof component !== 'function') ||
        component === null ||
        Array.isArray(component) ||
        (isObject(component) && typeof component['then'] === 'function')
      ) {
        throw new TypeError('getRootComponent() must return a Vue component');
      }

      const container = target.value.ownerDocument.createElement('div');

      container.dataset['fmrVueRoot'] = '';
      const app = createApp(component as never) as App;
      const configureApp = (instance as Partial<VueModuleInstance>).configureApp;
      let mountStarted = false;

      try {
        configureApp?.call(instance, app, context);
        mountStarted = true;
        app.mount(container);
      } catch (error) {
        if (mountStarted) {
          try {
            app.unmount();
          } catch (cleanupError) {
            throw new AggregateError(
              [error, cleanupError],
              'Vue mount failed and its detached app could not be unmounted',
            );
          }
        }

        throw error;
      }

      const record: VueMountRecord = {
        target: target.value,
        container,
        app,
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
        throw new TypeError('previous Vue mount must be active in the same DOM target');
      }

      if (old.container.parentNode !== old.target) {
        throw new TypeError('previous Vue root is no longer a child of its mount target');
      }

      if (next.container.parentNode !== null) {
        throw new TypeError('replacement Vue root must remain detached until commit');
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
        throw new TypeError('only an owned, detached prepared Vue mount can be aborted');
      }

      unmount(record);

      if (record.container.parentNode !== null) {
        throw new TypeError('prepared Vue root was attached outside the adapter during abort');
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
        throw new TypeError('Vue root was moved outside its original mount target');
      }

      unmount(record);

      if (record.container.parentNode === record.target) {
        record.target.removeChild(record.container);
      } else if (record.container.parentNode !== null) {
        throw new TypeError('Vue root was moved outside its original mount target');
      }

      record.state = 'released';
      ownedContainers.delete(record.container);
    },
  };
}
