import type { MountedHandle, PreparedMount } from '@federated-module-runtime/contracts';
import type { App } from 'vue';

export interface VueMountRecord {
  readonly target: Element;
  readonly container: HTMLDivElement;
  readonly app: App;
  unmounted: boolean;
  state: 'prepared' | 'mounted' | 'retired' | 'aborted' | 'released';
}

export const ownedContainers = new WeakMap<Element, VueMountRecord>();
export const mountRecords = new WeakSet<VueMountRecord>();

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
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

export function asRecord(token: { readonly value: unknown }, kind: string): VueMountRecord {
  if (!isObject(token.value) || !mountRecords.has(token.value as unknown as VueMountRecord)) {
    throw new TypeError(`${kind} token is invalid`);
  }

  return token.value as unknown as VueMountRecord;
}

export function assertPrepared(token: PreparedMount): VueMountRecord {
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

export function assertMounted(handle: MountedHandle): VueMountRecord {
  const record = asRecord(handle, 'mounted handle');

  if (record.state !== 'mounted' && record.state !== 'retired' && record.state !== 'released') {
    throw new TypeError('mounted Vue handle is no longer owned');
  }

  return record;
}

export function unmount(record: VueMountRecord): void {
  if (!record.unmounted) {
    record.app.unmount();
    record.unmounted = true;
  }
}
