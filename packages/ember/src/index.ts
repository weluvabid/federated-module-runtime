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

interface EmberMountRecord {
  readonly target: Element;
  readonly container: HTMLDivElement;
  readonly application: EmberApplication;
  readonly applicationInstance: EmberApplicationInstance;
  instanceDestroyed: boolean;
  applicationDestroyed: boolean;
  cleanupPromise: Promise<void> | undefined;
  state: 'prepared' | 'mounted' | 'retired' | 'aborted' | 'released';
}

const ownedContainers = new WeakMap<Element, EmberMountRecord>();
const mountRecords = new WeakSet<EmberMountRecord>();

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return isObject(value) && typeof value['then'] === 'function';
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

function isDestroyable(value: unknown): value is EmberDestroyable {
  return isObject(value) && typeof value['destroy'] === 'function';
}

function asRecord(token: { readonly value: unknown }, kind: string): EmberMountRecord {
  if (!isObject(token.value) || !mountRecords.has(token.value as unknown as EmberMountRecord)) {
    throw new TypeError(`${kind} token is invalid`);
  }

  return token.value as unknown as EmberMountRecord;
}

function assertPrepared(token: PreparedMount): EmberMountRecord {
  const record = asRecord(token, 'prepared mount');

  if (
    record.state !== 'prepared' ||
    ownedContainers.get(record.container) !== record ||
    record.container.parentNode !== null
  ) {
    throw new TypeError('prepared Ember mount is no longer owned or is not detached');
  }

  return record;
}

function assertMounted(handle: MountedHandle): EmberMountRecord {
  const record = asRecord(handle, 'mounted handle');

  if (record.state !== 'mounted' && record.state !== 'retired' && record.state !== 'released') {
    throw new TypeError('mounted Ember handle is no longer owned');
  }

  return record;
}

function destroyObject(
  value: EmberDestroyable,
  label: 'Ember application instance' | 'Ember application',
  run: EmberModuleAdapterOptions['run'],
): void {
  if (value.isDestroyed === true) {
    return;
  }

  run(() => {
    value.destroy();
  });

  if (value.isDestroyed === false) {
    throw new Error(`${label} destruction did not complete in the Ember run loop`);
  }
}

async function destroyRecord(
  record: EmberMountRecord,
  run: EmberModuleAdapterOptions['run'],
): Promise<void> {
  if (record.cleanupPromise !== undefined) {
    await record.cleanupPromise;

    return;
  }

  const cleanup = Promise.resolve().then(() => {
    if (!record.instanceDestroyed) {
      destroyObject(record.applicationInstance, 'Ember application instance', run);
      record.instanceDestroyed = true;
    }

    if (!record.applicationDestroyed) {
      destroyObject(record.application, 'Ember application', run);
      record.applicationDestroyed = true;
    }
  });

  record.cleanupPromise = cleanup;

  try {
    await cleanup;
  } catch (error) {
    if (record.cleanupPromise === cleanup) {
      record.cleanupPromise = undefined;
    }

    throw error;
  }
}

function destroyApplication(
  application: EmberApplication,
  run: EmberModuleAdapterOptions['run'],
): void {
  destroyObject(application, 'Ember application', run);
}

/**
 * Creates an Ember DOM adapter.
 *
 * The module namespace must export `createFMRModule(context)`. Its instance provides an isolated
 * Ember Application configured with `autoboot: false`; the adapter boots an ApplicationInstance
 * into a detached, adapter-owned root element and publishes that root only during FMR commit.
 */
export function createEmberModuleAdapter(options: EmberModuleAdapterOptions): ModuleAdapter {
  if (!isObject(options) || typeof options['run'] !== 'function') {
    throw new TypeError('Ember adapter requires the Ember run-loop function');
  }

  const id = options.id ?? 'ember-dom';

  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new TypeError('Ember adapter id must be a non-empty string');
  }

  const run = options.run;

  return {
    id,
    contractVersion: 1,
    capabilities: Object.freeze({ mount: true, atomicReplacement: true }),

    async instantiate(loaded: LoadedModule, context: RuntimeContext): Promise<ModuleInstance> {
      if (!isObject(loaded.value)) {
        throw new TypeError('Ember module namespace must be an object');
      }

      const factory = loaded.value['createFMRModule'];

      if (typeof factory !== 'function') {
        throw new TypeError('Ember module must export createFMRModule(context)');
      }

      const instance: unknown = await (factory as EmberModuleFactory).call(loaded.value, context);

      if (
        !isObject(instance) ||
        typeof instance['initialize'] !== 'function' ||
        typeof instance['dispose'] !== 'function' ||
        typeof instance['getApplication'] !== 'function' ||
        (instance['getURL'] !== undefined && typeof instance['getURL'] !== 'function')
      ) {
        throw new TypeError(
          'createFMRModule() must return an FMR lifecycle instance with getApplication(context)',
        );
      }

      return instance as unknown as EmberModuleInstance;
    },

    async prepareMount(
      instance: ModuleInstance,
      target: MountTarget,
      context: RuntimeContext,
    ): Promise<PreparedMount> {
      if (!isElement(target.value)) {
        throw new TypeError('Ember mount target must be a DOM Element');
      }

      if (target.value.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
        throw new TypeError('Ember mount target must be an HTML Element');
      }

      const moduleInstance = instance as Partial<EmberModuleInstance>;
      const getApplication = moduleInstance.getApplication;

      if (typeof getApplication !== 'function') {
        throw new TypeError('Ember module instance must implement getApplication()');
      }

      const application: unknown = getApplication.call(instance, context);

      if (!isObject(application) || !isDestroyable(application)) {
        throw new TypeError('getApplication() must return an Ember Application object');
      }

      if (typeof application['visit'] !== 'function') {
        throw new TypeError('Ember Application must implement visit(url, options)');
      }

      const getURL = moduleInstance.getURL;
      let url = '/';

      try {
        if (getURL !== undefined) {
          const result: unknown = getURL.call(instance, context);

          if (typeof result !== 'string' || result.trim().length === 0 || isThenable(result)) {
            throw new TypeError('getURL() must synchronously return a non-empty URL string');
          }

          url = result;
        }
      } catch (error) {
        try {
          destroyApplication(application as unknown as EmberApplication, run);
        } catch (cleanupError) {
          throw new AggregateError(
            [error, cleanupError],
            'Ember URL resolution failed and its application could not be destroyed',
          );
        }

        throw error;
      }

      const container = target.value.ownerDocument.createElement('div');

      container.dataset['fmrEmberRoot'] = '';

      let applicationInstance: unknown;

      try {
        applicationInstance = await (application as unknown as EmberApplication).visit(url, {
          location: 'none',
          rootElement: container,
        });

        if (!isDestroyable(applicationInstance)) {
          throw new TypeError('Ember Application.visit() must resolve to an ApplicationInstance');
        }
      } catch (error) {
        try {
          if (isDestroyable(applicationInstance)) {
            destroyObject(applicationInstance, 'Ember application instance', run);
          }

          destroyApplication(application as unknown as EmberApplication, run);
        } catch (cleanupError) {
          throw new AggregateError(
            [error, cleanupError],
            'Ember application boot failed and its detached instance could not be destroyed',
          );
        }

        throw error;
      }

      const record: EmberMountRecord = {
        target: target.value,
        container,
        application: application as unknown as EmberApplication,
        applicationInstance,
        instanceDestroyed: false,
        applicationDestroyed: false,
        cleanupPromise: undefined,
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
        throw new TypeError('previous Ember mount must be active in the same DOM target');
      }

      if (old.container.parentNode !== old.target) {
        throw new TypeError('previous Ember root is no longer a child of its mount target');
      }

      if (next.container.parentNode !== null) {
        throw new TypeError('replacement Ember root must remain detached until commit');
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
        throw new TypeError('only an owned, detached prepared Ember mount can be aborted');
      }

      await destroyRecord(record, run);

      if (record.container.parentNode !== null) {
        throw new TypeError('prepared Ember root was attached outside the adapter during abort');
      }

      record.container.replaceChildren();
      record.state = 'aborted';
      ownedContainers.delete(record.container);
    },

    async releaseMount(mounted: MountedHandle, _context: RuntimeContext): Promise<void> {
      const record = assertMounted(mounted);

      if (record.state === 'released') {
        return;
      }

      if (record.container.parentNode !== null && record.container.parentNode !== record.target) {
        throw new TypeError('Ember root was moved outside its original mount target');
      }

      await destroyRecord(record, run);

      if (record.container.parentNode === record.target) {
        record.target.removeChild(record.container);
      } else if (record.container.parentNode !== null) {
        throw new TypeError('Ember root was moved outside its original mount target');
      }

      record.container.replaceChildren();
      record.state = 'released';
      ownedContainers.delete(record.container);
    },
  };
}
