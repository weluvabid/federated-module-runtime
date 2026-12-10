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

export interface DOMModuleInstance extends ModuleInstance {
  /** Returns the detached root element owned by this module generation. */
  getMountElement(context: RuntimeContext): Element | Promise<Element>;
}

export type DOMModuleFactory = (
  context: RuntimeContext,
) => DOMModuleInstance | Promise<DOMModuleInstance>;

export interface DOMModuleNamespace {
  readonly createFMRModule: DOMModuleFactory;
}

interface DOMMountRecord {
  readonly target: Element;
  readonly element: Element;
  state: 'prepared' | 'mounted' | 'retired' | 'aborted' | 'released';
}

const ownedElements = new WeakMap<Element, DOMMountRecord>();
const mountRecords = new WeakSet<DOMMountRecord>();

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

function asRecord<T>(token: { readonly value: unknown }, kind: string): T {
  if (!isObject(token.value) || !mountRecords.has(token.value as unknown as DOMMountRecord)) {
    throw new TypeError(`${kind} token is invalid`);
  }

  return token.value as T;
}

function assertPrepared(token: PreparedMount): DOMMountRecord {
  const record = asRecord<DOMMountRecord>(token, 'prepared mount');

  if (record.state !== 'prepared' || ownedElements.get(record.element) !== record) {
    throw new TypeError('prepared mount is no longer owned or is not in the prepared state');
  }

  return record;
}

function assertMounted(handle: MountedHandle): DOMMountRecord {
  const record = asRecord<DOMMountRecord>(handle, 'mounted handle');

  if (record.state !== 'mounted' && record.state !== 'retired' && record.state !== 'released') {
    throw new TypeError('mounted handle is no longer owned');
  }

  return record;
}

/**
 * Creates a framework-neutral DOM adapter.
 *
 * The loaded module namespace must export `createFMRModule(context)`. The resulting instance
 * implements the ordinary FMR lifecycle contract and exposes `getMountElement(context)`.
 */
export function createDOMModuleAdapter(): ModuleAdapter {
  return {
    id: 'browser-dom',
    contractVersion: 1,
    capabilities: Object.freeze({ mount: true, atomicReplacement: true }),

    async instantiate(loaded: LoadedModule, context: RuntimeContext): Promise<ModuleInstance> {
      if (!isObject(loaded.value)) {
        throw new TypeError('browser DOM module namespace must be an object');
      }

      const factory = loaded.value['createFMRModule'];

      if (typeof factory !== 'function') {
        throw new TypeError('browser DOM module must export createFMRModule(context)');
      }

      const instance: unknown = await (factory as DOMModuleFactory).call(loaded.value, context);

      if (
        !isObject(instance) ||
        typeof instance['initialize'] !== 'function' ||
        typeof instance['dispose'] !== 'function' ||
        typeof instance['getMountElement'] !== 'function'
      ) {
        throw new TypeError(
          'createFMRModule() must return an FMR lifecycle instance with getMountElement()',
        );
      }

      return instance as unknown as DOMModuleInstance;
    },

    async prepareMount(
      instance: ModuleInstance,
      target: MountTarget,
      context: RuntimeContext,
    ): Promise<PreparedMount> {
      if (!isElement(target.value)) {
        throw new TypeError('browser DOM mount target must be an Element');
      }

      if (typeof (instance as Partial<DOMModuleInstance>).getMountElement !== 'function') {
        throw new TypeError('browser DOM module instance must implement getMountElement()');
      }

      const element = await (instance as DOMModuleInstance).getMountElement(context);

      if (!isElement(element)) {
        throw new TypeError('getMountElement() must return a DOM Element');
      }

      if (element === target.value) {
        throw new TypeError('module root element cannot be the mount target');
      }

      if (element.ownerDocument !== target.value.ownerDocument) {
        throw new TypeError('module root and mount target must belong to the same Document');
      }

      if (element.parentNode !== null) {
        throw new TypeError('module root element must be detached before preparation');
      }

      if (ownedElements.has(element)) {
        throw new TypeError('module root element is already owned by another mount');
      }

      const record: DOMMountRecord = {
        target: target.value,
        element,
        state: 'prepared',
      };

      ownedElements.set(element, record);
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
        next.target.appendChild(next.element);
        next.state = 'mounted';

        return Object.freeze({ active: Object.freeze({ value: next }) });
      }

      const old = assertMounted(previous);

      if (old.state !== 'mounted' || old.target !== next.target) {
        throw new TypeError('previous mount must be active in the same DOM target');
      }

      if (old.element.parentNode !== old.target) {
        throw new TypeError('previous module root is no longer a child of its mount target');
      }

      if (next.element.parentNode !== null) {
        throw new TypeError('replacement module root must remain detached until commit');
      }

      next.target.replaceChild(next.element, old.element);
      old.state = 'retired';
      next.state = 'mounted';

      return Object.freeze({
        active: Object.freeze({ value: next }),
        retired: previous,
      });
    },

    abortMount(prepared: PreparedMount, _context: RuntimeContext): void {
      const record = asRecord<DOMMountRecord>(prepared, 'prepared mount');

      if (record.state === 'aborted' || record.state === 'released') {
        return;
      }

      if (record.state !== 'prepared' || ownedElements.get(record.element) !== record) {
        throw new TypeError('only an owned, unpublished prepared mount can be aborted');
      }

      if (record.element.parentNode !== null) {
        throw new TypeError('prepared module root was attached outside the adapter');
      }

      record.state = 'aborted';
      ownedElements.delete(record.element);
    },

    releaseMount(mounted: MountedHandle, _context: RuntimeContext): void {
      const record = assertMounted(mounted);

      if (record.state === 'released') {
        return;
      }

      if (record.element.parentNode === record.target) {
        record.target.removeChild(record.element);
      } else if (record.element.parentNode !== null) {
        throw new TypeError('module root was moved outside its original mount target');
      }

      record.state = 'released';
      ownedElements.delete(record.element);
    },
  };
}
