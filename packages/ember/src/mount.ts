import type { MountedHandle, PreparedMount } from '@federated-module-runtime/contracts';
import type {
  EmberApplication,
  EmberApplicationInstance,
  EmberDestroyable,
  EmberModuleAdapterOptions,
} from './module.js';

export interface EmberMountRecord {
  readonly target: Element;
  readonly container: HTMLDivElement;
  readonly application: EmberApplication;
  readonly applicationInstance: EmberApplicationInstance;
  instanceDestroyed: boolean;
  applicationDestroyed: boolean;
  cleanupPromise: Promise<void> | undefined;
  state: 'prepared' | 'mounted' | 'retired' | 'aborted' | 'released';
}

export const ownedContainers = new WeakMap<Element, EmberMountRecord>();
export const mountRecords = new WeakSet<EmberMountRecord>();

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return isObject(value) && typeof value['then'] === 'function';
}

export function isElement(value: unknown): value is Element {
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

export function isDestroyable(value: unknown): value is EmberDestroyable {
  return isObject(value) && typeof value['destroy'] === 'function';
}

export function asRecord(token: { readonly value: unknown }, kind: string): EmberMountRecord {
  if (!isObject(token.value) || !mountRecords.has(token.value as unknown as EmberMountRecord)) {
    throw new TypeError(`${kind} token is invalid`);
  }

  return token.value as unknown as EmberMountRecord;
}

export function assertPrepared(token: PreparedMount): EmberMountRecord {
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

export function assertMounted(handle: MountedHandle): EmberMountRecord {
  const record = asRecord(handle, 'mounted handle');

  if (record.state !== 'mounted' && record.state !== 'retired' && record.state !== 'released') {
    throw new TypeError('mounted Ember handle is no longer owned');
  }

  return record;
}

export function destroyObject(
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

export async function destroyRecord(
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

export function destroyApplication(
  application: EmberApplication,
  run: EmberModuleAdapterOptions['run'],
): void {
  destroyObject(application, 'Ember application', run);
}
