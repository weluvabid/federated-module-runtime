import type {
  LoadedModule,
  ModuleLoader,
  ModuleManifest,
  ModuleInstanceSnapshot,
  ResolvedModule,
  ResolvedPlan,
} from '../packages/contracts/src/index.js';
import { ModuleAdapterRegistry, ModuleLoaderRegistry } from '../packages/core/src/integrations.js';
import { FMRRuntime } from '../packages/core/src/runtime.js';
import { createDOMModuleAdapter, type DOMModuleInstance } from '../packages/dom/src/index.js';

export interface BrowserModuleHooks {
  readonly initialize?: () => void | Promise<void>;
  readonly prepare?: () => void | Promise<void>;
  readonly dispose?: () => void | Promise<void>;
}

export interface BrowserHarness {
  register(artifactId: string, root: Element, hooks?: BrowserModuleHooks): void;
  activate(artifactId: string, target: Element): Promise<readonly ModuleInstanceSnapshot[]>;
  replace(artifactId: string): Promise<readonly ModuleInstanceSnapshot[]>;
  shutdown(): ReturnType<FMRRuntime['shutdown']>;
  dispose(): ReturnType<FMRRuntime['dispose']>;
  inspect(): readonly ModuleInstanceSnapshot[];
}

export function createHarness(events: string[]): BrowserHarness {
  const definitions = new Map<string, { readonly create: () => DOMModuleInstance }>();
  const loaders = new ModuleLoaderRegistry();
  const adapters = new ModuleAdapterRegistry();

  const loader: ModuleLoader = {
    id: 'browser-test-loader',
    contractVersion: 1,
    async load(request): Promise<LoadedModule> {
      const definition = definitions.get(request.manifest.artifact.id);

      if (!definition) {
        throw new Error(`no browser test module registered for ${request.manifest.artifact.id}`);
      }

      return {
        manifest: request.manifest,
        value: { createFMRModule: definition.create },
      };
    },
  };

  loaders.register(loader);
  adapters.register(createDOMModuleAdapter());

  let nextId = 0;
  const runtime = new FMRRuntime({
    runtimeId: 'browser-integration-tests',
    loaders,
    adapters,
    idFactory: () => `browser-test-${++nextId}`,
  });

  function manifest(artifactId: string): ModuleManifest {
    return {
      manifestVersion: 1,
      contractVersion: 1,
      id: 'app.shell',
      version: { major: 1, minor: 0, patch: 0 },
      artifact: {
        id: artifactId,
        integrity: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      },
      loader: { id: 'browser-test-loader' },
      adapter: { id: 'browser-dom' },
      dependencies: [],
    };
  }

  function plan(artifactId: string): ResolvedPlan {
    const resolved: ResolvedModule = { manifest: manifest(artifactId), dependencies: [] };

    return {
      registrySnapshotId: 'browser-test-registry',
      policyRevision: 'browser-test-policy',
      rootModuleIds: ['app.shell'],
      modules: [resolved],
      decisions: [],
    };
  }

  return {
    register(artifactId, root, hooks = {}) {
      if (definitions.has(artifactId)) {
        throw new TypeError(`browser test artifact '${artifactId}' is already registered`);
      }

      const instance = {
        initialize: async () => {
          events.push(`initialize:${artifactId}`);
          await hooks.initialize?.();
        },
        ...(hooks.prepare === undefined
          ? {}
          : {
              prepare: async () => {
                events.push(`prepare:${artifactId}`);
                await hooks.prepare?.();
              },
            }),
        dispose: async () => {
          events.push(`dispose:${artifactId}`);
          await hooks.dispose?.();
        },
        getMountElement: () => root,
      };

      definitions.set(artifactId, {
        create: () => {
          events.push(`instantiate:${artifactId}`);

          return instance;
        },
      });
    },

    activate(artifactId, target) {
      return runtime.activate(plan(artifactId), {
        mountTargets: new Map([['app.shell', { id: 'browser-test-slot', value: target }]]),
      });
    },

    replace(artifactId) {
      return runtime.replace(plan(artifactId));
    },

    shutdown() {
      return runtime.shutdown();
    },

    dispose() {
      return runtime.dispose('app.shell');
    },

    inspect() {
      return runtime.inspect('app.shell');
    },
  };
}
