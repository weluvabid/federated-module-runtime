import type { MountedHandle, PreparedMount } from '@federated-module-runtime/contracts';
import type { SvelteModuleAdapterOptions } from './module.js';

export type SvelteUnmount = SvelteModuleAdapterOptions['runtime']['unmount'];

export interface SvelteMountRecord {
  readonly target: Element;
  readonly container: HTMLDivElement;
  readonly component: unknown;
  readonly runtime: SvelteModuleAdapterOptions['runtime'];
  unmounted: boolean;
  unmountPromise: Promise<void> | undefined;
  state: 'prepared' | 'mounted' | 'retired' | 'aborted' | 'released';
}

export const ownedContainers = new WeakMap<Element, SvelteMountRecord>();
export const mountRecords = new WeakSet<SvelteMountRecord>();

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

export function isThenable(value: unknown): boolean {
  return isObject(value) && typeof value['then'] === 'function';
}

export function asRecord(token: { readonly value: unknown }, kind: string): SvelteMountRecord {
  if (!isObject(token.value) || !mountRecords.has(token.value as unknown as SvelteMountRecord)) {
    throw new TypeError(`${kind} token is invalid`);
  }

  return token.value as unknown as SvelteMountRecord;
}

export function assertPrepared(token: PreparedMount): SvelteMountRecord {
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

export function assertMounted(handle: MountedHandle): SvelteMountRecord {
  const record = asRecord(handle, 'mounted handle');

  if (record.state !== 'mounted' && record.state !== 'retired' && record.state !== 'released') {
    throw new TypeError('mounted Svelte handle is no longer owned');
  }

  return record;
}

export async function unmountRecord(record: SvelteMountRecord): Promise<void> {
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
