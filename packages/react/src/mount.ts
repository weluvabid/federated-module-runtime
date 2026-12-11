import type { MountedHandle, PreparedMount } from '@federated-module-runtime/contracts';

interface ReactRootHandle {
  unmount(): void;
}

export interface ReactMountRecord {
  readonly target: Element;
  readonly container: HTMLDivElement;
  readonly root: ReactRootHandle;
  unmounted: boolean;
  state: 'prepared' | 'mounted' | 'retired' | 'aborted' | 'released';
}

export const ownedContainers = new WeakMap<Element, ReactMountRecord>();
export const mountRecords = new WeakSet<ReactMountRecord>();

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

export function asRecord(token: { readonly value: unknown }, kind: string): ReactMountRecord {
  if (!isObject(token.value) || !mountRecords.has(token.value as unknown as ReactMountRecord)) {
    throw new TypeError(`${kind} token is invalid`);
  }

  return token.value as unknown as ReactMountRecord;
}

export function assertPrepared(token: PreparedMount): ReactMountRecord {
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

export function assertMounted(handle: MountedHandle): ReactMountRecord {
  const record = asRecord(handle, 'mounted handle');

  if (record.state !== 'mounted' && record.state !== 'retired' && record.state !== 'released') {
    throw new TypeError('mounted React handle is no longer owned');
  }

  return record;
}

export function unmount(record: ReactMountRecord): void {
  if (!record.unmounted) {
    record.root.unmount();
    record.unmounted = true;
  }
}
