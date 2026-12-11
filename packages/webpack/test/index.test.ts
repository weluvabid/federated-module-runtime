import { describe, expect, it, vi } from 'vitest';
import type { LoadRequest, ModuleManifest } from '@federated-module-runtime/contracts';
import { createWebpackModuleLoader, type WebpackRemoteContainer } from '../src/index.js';

const manifest: ModuleManifest = Object.freeze({
  manifestVersion: 1,
  contractVersion: 1,
  id: 'commerce.catalog',
  version: Object.freeze({ major: 1, minor: 2, patch: 3 }),
  artifact: Object.freeze({
    id: 'catalog-build-1',
    integrity: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  }),
  loader: Object.freeze({ id: 'webpack-mf' }),
  adapter: Object.freeze({ id: 'headless' }),
  dependencies: Object.freeze([]),
});

const request: LoadRequest = Object.freeze({
  manifest,
  operationId: 'operation-1',
  generation: 7,
});

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;

  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return { promise, resolve, reject };
}

function remote(
  overrides: Partial<{
    container: WebpackRemoteContainer;
    exposedModule: string;
    shareScope: object;
  }> = {},
) {
  const shareScope = overrides.shareScope ?? {};
  const namespace = Object.freeze({ createFMRModule: vi.fn() });
  const factory = vi.fn(() => namespace);
  const container: WebpackRemoteContainer = overrides.container ?? {
    init: vi.fn(),
    get: vi.fn(async () => factory),
  };

  return {
    descriptor: {
      container,
      exposedModule: overrides.exposedModule ?? './catalog',
      shareScope,
    },
    container,
    namespace,
    factory,
    shareScope,
  };
}

describe('Webpack Module Federation loader', () => {
  it('initializes the host share scope and remote before acquiring an exposed module', async () => {
    const fixture = remote();
    const order: string[] = [];
    const initializeSharing = vi.fn(() => {
      order.push('share');
    });

    vi.mocked(fixture.container.init).mockImplementation(() => {
      order.push('container');
    });
    vi.mocked(fixture.container.get).mockImplementation(async () => {
      order.push('get');

      return fixture.factory;
    });

    const loader = createWebpackModuleLoader({
      resolve: () => fixture.descriptor,
      initializeSharing,
    });

    const loaded = await loader.load(request, new AbortController().signal);

    expect(loader.id).toBe('webpack-mf');
    expect(loader.contractVersion).toBe(1);
    expect(order).toEqual(['share', 'container', 'get']);
    expect(initializeSharing).toHaveBeenCalledWith(fixture.shareScope);
    expect(fixture.container.init).toHaveBeenCalledWith(fixture.shareScope);
    expect(fixture.container.get).toHaveBeenCalledWith('./catalog');
    expect(fixture.factory).toHaveBeenCalledOnce();
    expect(loaded).toEqual({ manifest, value: fixture.namespace });
    expect(Object.isFrozen(loaded)).toBe(true);
  });

  it('shares concurrent host and remote initialization for the same scope', async () => {
    const fixture = remote();
    const shareInitialization = deferred<void>();
    const containerInitialization = deferred<void>();
    const initializeSharing = vi.fn(() => shareInitialization.promise);

    vi.mocked(fixture.container.init).mockImplementation(() => containerInitialization.promise);

    const loader = createWebpackModuleLoader({
      resolve: () => fixture.descriptor,
      initializeSharing,
    });

    const first = loader.load(request, new AbortController().signal);
    const second = loader.load(request, new AbortController().signal);

    await vi.waitFor(() => expect(initializeSharing).toHaveBeenCalledOnce());

    shareInitialization.resolve();
    await vi.waitFor(() => expect(fixture.container.init).toHaveBeenCalledOnce());

    containerInitialization.resolve();
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(fixture.container.get).toHaveBeenCalledTimes(2);
  });

  it('rejects reusing one remote container with a different share scope', async () => {
    const fixture = remote();
    const otherScope = {};
    const loader = createWebpackModuleLoader({
      resolve: () => fixture.descriptor,
    });

    await loader.load(request, new AbortController().signal);

    const secondLoader = createWebpackModuleLoader({
      resolve: () => ({ ...fixture.descriptor, shareScope: otherScope }),
    });

    await expect(secondLoader.load(request, new AbortController().signal)).rejects.toThrow(
      'already initialized with a different share scope',
    );
    expect(fixture.container.init).toHaveBeenCalledOnce();
    expect(fixture.container.get).toHaveBeenCalledOnce();
  });

  it('evicts a rejected container initialization so a later operation can retry', async () => {
    const fixture = remote();
    const failure = new Error('remote init failed');

    vi.mocked(fixture.container.init)
      .mockRejectedValueOnce(failure)
      .mockImplementationOnce(() => Promise.resolve());

    const loader = createWebpackModuleLoader({ resolve: () => fixture.descriptor });

    await expect(loader.load(request, new AbortController().signal)).rejects.toBe(failure);
    await expect(loader.load(request, new AbortController().signal)).resolves.toMatchObject({
      value: fixture.namespace,
    });
    expect(fixture.container.init).toHaveBeenCalledTimes(2);
  });

  it('does not publish exports when cancellation occurs during remote acquisition', async () => {
    const fixture = remote();
    const acquisition = deferred<() => unknown>();

    vi.mocked(fixture.container.get).mockReturnValue(acquisition.promise);

    const controller = new AbortController();
    const reason = new Error('cancelled during remote acquisition');
    const loader = createWebpackModuleLoader({ resolve: () => fixture.descriptor });

    const loading = loader.load(request, controller.signal);

    await vi.waitFor(() => expect(fixture.container.get).toHaveBeenCalledOnce());
    controller.abort(reason);
    acquisition.resolve(fixture.factory);

    await expect(loading).rejects.toBe(reason);
    expect(fixture.factory).not.toHaveBeenCalled();
  });

  it('propagates resolver and remote protocol failures', async () => {
    const resolverFailure = new Error('remote unavailable');
    const resolverLoader = createWebpackModuleLoader({
      resolve: () => Promise.reject(resolverFailure),
    });

    await expect(resolverLoader.load(request, new AbortController().signal)).rejects.toBe(
      resolverFailure,
    );

    const remoteFailure = new Error('exposed module unavailable');
    const fixture = remote();

    vi.mocked(fixture.container.get).mockRejectedValue(remoteFailure);

    const remoteLoader = createWebpackModuleLoader({ resolve: () => fixture.descriptor });

    await expect(remoteLoader.load(request, new AbortController().signal)).rejects.toBe(
      remoteFailure,
    );
  });

  it('rejects malformed descriptors and invalid factories or exports', async () => {
    const invalidDescriptor = createWebpackModuleLoader({
      resolve: () => ({ container: {}, exposedModule: './catalog', shareScope: {} }) as never,
    });
    const invalidFactory = remote();

    vi.mocked(invalidFactory.container.get).mockResolvedValue('not-a-factory' as never);
    const invalidExports = remote();

    vi.mocked(invalidExports.container.get).mockResolvedValue(() => null);

    await expect(invalidDescriptor.load(request, new AbortController().signal)).rejects.toThrow(
      'must implement init() and get()',
    );
    await expect(
      createWebpackModuleLoader({ resolve: () => invalidFactory.descriptor }).load(
        request,
        new AbortController().signal,
      ),
    ).rejects.toThrow('did not return a module factory');
    await expect(
      createWebpackModuleLoader({ resolve: () => invalidExports.descriptor }).load(
        request,
        new AbortController().signal,
      ),
    ).rejects.toThrow('must return an exports object');
  });

  it('validates construction options and cancellation before resolution', async () => {
    expect(() => createWebpackModuleLoader({ resolve: undefined } as never)).toThrow(
      'requires a resolve(request) function',
    );
    expect(() =>
      createWebpackModuleLoader({
        resolve: () => remote().descriptor,
        initializeSharing: null,
      } as never),
    ).toThrow('initializeSharing must be a function');

    const controller = new AbortController();
    const reason = new Error('cancelled before resolution');
    const resolve = vi.fn(() => remote().descriptor);
    const loader = createWebpackModuleLoader({ resolve });

    controller.abort(reason);

    await expect(loader.load(request, controller.signal)).rejects.toBe(reason);
    expect(resolve).not.toHaveBeenCalled();
  });
});
