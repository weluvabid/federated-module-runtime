import type { ModuleAdapter, MountTarget } from '@federated-module-runtime/contracts';

export type AtomicMountAdapter = Extract<
  ModuleAdapter,
  { readonly capabilities: { readonly mount: true; readonly atomicReplacement: true } }
>;

/** Narrows the adapter union for tests that exercise mount lifecycle hooks. */
export function assertAtomicMountAdapter(
  adapter: ModuleAdapter,
): asserts adapter is AtomicMountAdapter {
  if (adapter.capabilities.mount !== true || adapter.capabilities.atomicReplacement !== true) {
    throw new TypeError(`Adapter ${adapter.id} does not support atomic mounting`);
  }
}

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

export class FakeElement {
  readonly nodeType = 1;
  readonly namespaceURI = HTML_NAMESPACE;
  readonly dataset: Record<string, string> = {};
  parentNode: FakeElement | null = null;
  readonly children: FakeElement[] = [];

  constructor(readonly ownerDocument: FakeDocument) {}

  appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      throw new TypeError('child already has a parent');
    }

    child.parentNode = this;
    this.children.push(child);

    return child;
  }

  replaceChild<T extends FakeElement>(next: T, previous: FakeElement): FakeElement {
    const index = this.children.indexOf(previous);

    if (index < 0 || next.parentNode !== null) {
      throw new TypeError('invalid replacement');
    }

    this.children[index] = next;
    next.parentNode = this;
    previous.parentNode = null;

    return previous;
  }

  removeChild<T extends FakeElement>(child: T): T {
    const index = this.children.indexOf(child);

    if (index < 0) {
      throw new TypeError('not a child');
    }

    this.children.splice(index, 1);
    child.parentNode = null;

    return child;
  }

  replaceChildren(...children: FakeElement[]): void {
    for (const child of this.children) {
      child.parentNode = null;
    }

    this.children.length = 0;

    for (const child of children) {
      this.appendChild(child);
    }
  }
}

export class FakeDocument {
  createElement(): FakeElement {
    return new FakeElement(this);
  }
}

export function createFakeMountTarget(id = 'slot'): {
  readonly document: FakeDocument;
  readonly element: FakeElement;
  readonly target: MountTarget;
} {
  const document = new FakeDocument();
  const element = new FakeElement(document);

  return {
    document,
    element,
    target: { id, value: element as unknown as Element },
  };
}
