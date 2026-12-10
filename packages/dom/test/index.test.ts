import { describe, expect, it, vi } from 'vitest';
import type {
  LoadedModule,
  ModuleAdapter,
  ModuleManifest,
  ModuleLoader,
  MountTarget,
  ResolvedModule,
  ResolvedPlan,
  RuntimeContext,
} from '@federated-module-runtime/contracts';
import { createDOMModuleAdapter, type DOMModuleInstance } from '../src/index.js';
import { FMRRuntime } from '../../core/src/runtime.js';
import { ModuleAdapterRegistry, ModuleLoaderRegistry } from '../../core/src/integrations.js';

class FakeElement {
  readonly nodeType = 1;
  parentNode: FakeElement | null = null;
  readonly children: FakeElement[] = [];

  constructor(readonly ownerDocument: object) {}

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
}

const asElement = (element: FakeElement): Element => element as unknown as Element;
const asContext = (): RuntimeContext =>
  ({ signal: new AbortController().signal }) as RuntimeContext;

function createAdapter(): Extract<
  ModuleAdapter,
  { readonly capabilities: { readonly mount: true; readonly atomicReplacement: true } }
> {
  const adapter = createDOMModuleAdapter();

  if (!adapter.capabilities.mount || !adapter.capabilities.atomicReplacement) {
    throw new TypeError('DOM adapter must support atomic mounting');
  }

  return adapter as Extract<
    ModuleAdapter,
    { readonly capabilities: { readonly mount: true; readonly atomicReplacement: true } }
  >;
}

function createInstance(root: FakeElement): DOMModuleInstance {
  return {
    initialize: vi.fn(),
    dispose: vi.fn(),
    getMountElement: vi.fn(() => asElement(root)),
  };
}

function createLoaded(instance: DOMModuleInstance): LoadedModule {
  return {
    manifest: {} as ModuleManifest,
    value: { createFMRModule: vi.fn(() => instance) },
  };
}

function target(id: string, element: FakeElement): MountTarget {
  return { id, value: asElement(element) };
}

describe('browser DOM adapter', () => {
  it('instantiates the module factory from the loaded namespace', async () => {
    const adapter = createAdapter();
    const root = new FakeElement({});
    const instance = createInstance(root);
    const loaded = createLoaded(instance);
    const context = asContext();

    await expect(adapter.instantiate(loaded, context)).resolves.toBe(instance);
    expect(loaded.value).toHaveProperty('createFMRModule');
  });

  it('preserves unrelated host children when publishing a module root', async () => {
    const adapter = createAdapter();
    const document = {};
    const host = new FakeElement(document);
    const hostChild = new FakeElement(document);
    const root = new FakeElement(document);

    host.appendChild(hostChild);

    const instance = createInstance(root);
    const prepared = await adapter.prepareMount(instance, target('slot', host), asContext());
    const result = await adapter.commitMount(prepared, undefined, asContext());

    expect(host.children).toEqual([hostChild, root]);
    expect(result.retired).toBeUndefined();
    expect(root.parentNode).toBe(host);
  });

  it('atomically replaces the exact previous handle and releases generations independently', async () => {
    const adapter = createAdapter();
    const document = {};
    const host = new FakeElement(document);
    const firstRoot = new FakeElement(document);
    const secondRoot = new FakeElement(document);

    const firstPrepared = await adapter.prepareMount(
      createInstance(firstRoot),
      target('slot', host),
      asContext(),
    );
    const first = (await adapter.commitMount(firstPrepared, undefined, asContext())).active;

    const secondPrepared = await adapter.prepareMount(
      createInstance(secondRoot),
      target('slot', host),
      asContext(),
    );
    const second = await adapter.commitMount(secondPrepared, first, asContext());

    expect(second.retired).toBe(first);
    expect(host.children).toEqual([secondRoot]);
    expect(firstRoot.parentNode).toBeNull();
    expect(secondRoot.parentNode).toBe(host);

    await adapter.releaseMount(first, asContext());
    expect(host.children).toEqual([secondRoot]);

    await adapter.releaseMount(second.active, asContext());
    expect(host.children).toEqual([]);
    await adapter.releaseMount(second.active, asContext());
    expect(host.children).toEqual([]);
  });

  it('leaves the old mount untouched when replacement preconditions fail', async () => {
    const adapter = createAdapter();
    const document = {};
    const firstHost = new FakeElement(document);
    const otherHost = new FakeElement(document);
    const firstRoot = new FakeElement(document);
    const nextRoot = new FakeElement(document);

    const firstPrepared = await adapter.prepareMount(
      createInstance(firstRoot),
      target('first', firstHost),
      asContext(),
    );
    const first = (await adapter.commitMount(firstPrepared, undefined, asContext())).active;

    const nextPrepared = await adapter.prepareMount(
      createInstance(nextRoot),
      target('other', otherHost),
      asContext(),
    );

    await expect(
      Promise.resolve().then(() => adapter.commitMount(nextPrepared, first, asContext())),
    ).rejects.toThrow('previous mount must be active in the same DOM target');
    expect(firstHost.children).toEqual([firstRoot]);
    expect(otherHost.children).toEqual([]);

    await adapter.abortMount(nextPrepared, asContext());
    await adapter.abortMount(nextPrepared, asContext());
    expect(nextRoot.parentNode).toBeNull();
  });

  it('rejects connected roots, cross-document roots and duplicate root ownership', async () => {
    const adapter = createAdapter();
    const document = {};
    const otherDocument = {};
    const host = new FakeElement(document);
    const otherHost = new FakeElement(document);
    const connected = new FakeElement(document);
    const connectedRoot = new FakeElement(document);

    connected.appendChild(connectedRoot);

    await expect(
      adapter.prepareMount(createInstance(connectedRoot), target('slot', host), asContext()),
    ).rejects.toThrow('module root element must be detached');

    const foreignRoot = new FakeElement(otherDocument);

    await expect(
      adapter.prepareMount(createInstance(foreignRoot), target('slot', host), asContext()),
    ).rejects.toThrow('same Document');

    const sharedRoot = new FakeElement(document);
    const first = await adapter.prepareMount(
      createInstance(sharedRoot),
      target('first', host),
      asContext(),
    );

    await expect(
      adapter.prepareMount(createInstance(sharedRoot), target('second', otherHost), asContext()),
    ).rejects.toThrow('already owned');

    await adapter.abortMount(first, asContext());
  });

  it('retains cleanup ownership if external code moves a mounted root', async () => {
    const adapter = createAdapter();
    const document = {};
    const host = new FakeElement(document);
    const foreignHost = new FakeElement(document);
    const root = new FakeElement(document);

    const prepared = await adapter.prepareMount(
      createInstance(root),
      target('slot', host),
      asContext(),
    );
    const mounted = (await adapter.commitMount(prepared, undefined, asContext())).active;

    host.removeChild(root);
    foreignHost.appendChild(root);

    await expect(
      Promise.resolve().then(() => adapter.releaseMount(mounted, asContext())),
    ).rejects.toThrow('module root was moved outside its original mount target');
    expect(root.parentNode).toBe(foreignHost);

    foreignHost.removeChild(root);
    host.appendChild(root);
    await adapter.releaseMount(mounted, asContext());
    expect(host.children).toEqual([]);
  });

  it('validates target and module factory contracts at the adapter boundary', async () => {
    const adapter = createAdapter();
    const document = {};
    const root = new FakeElement(document);

    await expect(
      adapter.prepareMount(createInstance(root), { id: 'invalid', value: {} }, asContext()),
    ).rejects.toThrow('mount target must be an Element');

    await expect(
      adapter.instantiate(
        {
          manifest: {} as ModuleManifest,
          value: {},
        },
        asContext(),
      ),
    ).rejects.toThrow('must export createFMRModule');

    await expect(
      adapter.instantiate(
        {
          manifest: {} as ModuleManifest,
          value: { createFMRModule: vi.fn(() => ({ initialize: vi.fn() })) },
        },
        asContext(),
      ),
    ).rejects.toThrow('must return an FMR lifecycle instance');
  });

  it('aborts a prepared root only while it remains detached', async () => {
    const adapter = createAdapter();
    const document = {};
    const host = new FakeElement(document);
    const root = new FakeElement(document);
    const prepared = await adapter.prepareMount(
      createInstance(root),
      target('slot', host),
      asContext(),
    );

    host.appendChild(root);
    await expect(
      Promise.resolve().then(() => adapter.abortMount(prepared, asContext())),
    ).rejects.toThrow('prepared module root was attached outside the adapter');

    host.removeChild(root);
    await adapter.abortMount(prepared, asContext());
    await adapter.abortMount(prepared, asContext());
    expect(root.parentNode).toBeNull();
  });
});

function runtimeManifest(artifactId: string): ModuleManifest {
  return {
    manifestVersion: 1,
    contractVersion: 1,
    id: 'app.shell',
    version: { major: 1, minor: 0, patch: 0 },
    artifact: {
      id: artifactId,
      integrity: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    },
    loader: { id: 'dom-test-loader' },
    adapter: { id: 'browser-dom' },
    dependencies: [],
  };
}

function runtimePlan(moduleManifest: ModuleManifest): ResolvedPlan {
  const resolved: ResolvedModule = { manifest: moduleManifest, dependencies: [] };

  return {
    registrySnapshotId: 'dom-test-registry',
    policyRevision: 'dom-test-policy',
    rootModuleIds: [moduleManifest.id],
    modules: [resolved],
    decisions: [],
  };
}

function createRuntime(instances: ReadonlyMap<string, DOMModuleInstance>): FMRRuntime {
  const loaders = new ModuleLoaderRegistry();
  const adapters = new ModuleAdapterRegistry();
  const loader: ModuleLoader = {
    id: 'dom-test-loader',
    contractVersion: 1,
    async load(request) {
      return {
        manifest: request.manifest,
        value: {
          createFMRModule: () => {
            const instance = instances.get(request.manifest.artifact.id);

            if (!instance) {
              throw new Error(`missing test instance for ${request.manifest.artifact.id}`);
            }

            return instance;
          },
        },
      };
    },
  };

  loaders.register(loader);
  adapters.register(createDOMModuleAdapter());

  return new FMRRuntime({ runtimeId: 'dom-integration-test', loaders, adapters });
}

describe('FMR runtime integration', () => {
  it('activates, atomically replaces and shuts down a browser DOM module', async () => {
    const document = {};
    const host = new FakeElement(document);
    const firstRoot = new FakeElement(document);
    const nextRoot = new FakeElement(document);
    const firstInstance = createInstance(firstRoot);
    const nextInstance = createInstance(nextRoot);
    const runtime = createRuntime(
      new Map([
        ['catalog-v1', firstInstance],
        ['catalog-v2', nextInstance],
      ]),
    );
    const firstManifest = runtimeManifest('catalog-v1');
    const nextManifest = runtimeManifest('catalog-v2');

    await runtime.activate(runtimePlan(firstManifest), {
      mountTargets: new Map([['app.shell', target('catalog-slot', host)]]),
    });
    expect(host.children).toEqual([firstRoot]);

    await runtime.replace(runtimePlan(nextManifest));
    expect(host.children).toEqual([nextRoot]);
    expect(firstInstance.dispose).toHaveBeenCalledOnce();
    expect(runtime.inspect('app.shell')).toMatchObject([
      { artifactId: 'catalog-v2', generation: 2, ownership: 'current', state: 'mounted' },
    ]);

    const report = await runtime.shutdown();

    expect(report).toHaveLength(1);
    expect(host.children).toEqual([]);
    expect(nextInstance.dispose).toHaveBeenCalledOnce();
  });

  it('keeps the published DOM root when replacement preparation fails', async () => {
    const document = {};
    const host = new FakeElement(document);
    const firstRoot = new FakeElement(document);
    const failedRoot = new FakeElement(document);
    const firstInstance = createInstance(firstRoot);
    const failedInstance: DOMModuleInstance = {
      ...createInstance(failedRoot),
      prepare: vi.fn(async () => {
        throw new Error('staging failed');
      }),
    };
    const runtime = createRuntime(
      new Map([
        ['catalog-v1', firstInstance],
        ['catalog-v2', failedInstance],
      ]),
    );

    await runtime.activate(runtimePlan(runtimeManifest('catalog-v1')), {
      mountTargets: new Map([['app.shell', target('catalog-slot', host)]]),
    });

    await expect(runtime.replace(runtimePlan(runtimeManifest('catalog-v2')))).rejects.toThrowError(
      expect.objectContaining({ code: 'REPLACEMENT_FAILED', phase: 'prepare' }),
    );

    expect(host.children).toEqual([firstRoot]);
    expect(firstInstance.dispose).not.toHaveBeenCalled();
    expect(failedInstance.dispose).toHaveBeenCalledOnce();
    expect(runtime.inspect('app.shell')).toMatchObject([
      { artifactId: 'catalog-v1', generation: 1, ownership: 'current', state: 'mounted' },
    ]);

    await runtime.shutdown();
  });
});
