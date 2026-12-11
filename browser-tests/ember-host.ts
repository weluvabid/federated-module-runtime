import type {
  ModuleManifest,
  ModuleRequest,
  ModuleLoader,
  ResolvedPlan,
  SemanticVersion,
} from '../packages/contracts/src/index.js';
import {
  createResolutionPlan,
  FMRRuntime,
  ModuleAdapterRegistry,
  ModuleLoaderRegistry,
  ModuleRegistry,
} from '../packages/core/src/index.js';
import { createEmberModuleAdapter } from '../packages/ember/src/index.js';

interface EmberCounters {
  visited: number;
  visitedWhileDetached: number;
  destroyedInstances: number;
  destroyedApplications: number;
  runLoopCalls: number;
}

declare global {
  interface Window {
    fmrEmberCounters?: EmberCounters;
  }
}

const MODULE_ID = 'app.ember-catalog';
const ARTIFACTS = new Map([
  ['catalog-v1', 'release 1'],
  ['catalog-v2', 'release 2'],
  ['catalog-fail', 'broken'],
]);
const INTEGRITY = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

function manifest(artifactId: string, version: SemanticVersion): ModuleManifest {
  return {
    manifestVersion: 1,
    contractVersion: 1,
    id: MODULE_ID,
    version,
    artifact: { id: artifactId, integrity: INTEGRITY },
    loader: { id: 'ember-fixture-loader' },
    adapter: { id: 'ember-dom' },
    dependencies: [],
  };
}

function exactVersion(version: SemanticVersion) {
  return {
    lower: { version, inclusive: true },
    upper: { version, inclusive: true },
  };
}

function requireElement<T extends Element>(document: Document, selector: string): T {
  const element = document.querySelector<T>(selector);

  if (!element) {
    throw new Error(`Ember browser fixture is missing required element '${selector}'`);
  }

  return element;
}

function createApplication(release: string, counters: EmberCounters) {
  let applicationDestroyed = false;

  return {
    autoboot: false as const,
    get isDestroyed() {
      return applicationDestroyed;
    },
    destroy() {
      if (!applicationDestroyed) {
        applicationDestroyed = true;
        counters.destroyedApplications += 1;
      }
    },
    async visit(_url: string, options: { rootElement: HTMLElement; location: 'none' }) {
      if (release === 'broken') {
        throw new Error('Ember fixture application boot failed');
      }

      const root = options.rootElement.ownerDocument.createElement('section');

      root.dataset['testid'] = 'ember-module-root';
      root.textContent = `Ember catalog · ${release}`;
      options.rootElement.appendChild(root);
      counters.visited += 1;

      if (!options.rootElement.isConnected) {
        counters.visitedWhileDetached += 1;
      }

      let instanceDestroyed = false;

      return {
        get isDestroyed() {
          return instanceDestroyed;
        },
        destroy() {
          if (!instanceDestroyed) {
            instanceDestroyed = true;
            counters.destroyedInstances += 1;
            root.remove();
          }
        },
      };
    },
  };
}

function createFMRModule(release: string, counters: EmberCounters) {
  return {
    initialize() {},
    dispose() {},
    getApplication() {
      return createApplication(release, counters);
    },
    getURL() {
      return '/catalog';
    },
  };
}

export function start(document: Document = window.document): void {
  const target = requireElement<HTMLElement>(document, '#module-slot');
  const status = requireElement<HTMLElement>(document, '#runtime-status');
  const activateButton = requireElement<HTMLButtonElement>(document, '#activate');
  const replaceButton = requireElement<HTMLButtonElement>(document, '#replace');
  const failReplaceButton = requireElement<HTMLButtonElement>(document, '#fail-replace');
  const shutdownButton = requireElement<HTMLButtonElement>(document, '#shutdown');

  const counters: EmberCounters = {
    visited: 0,
    visitedWhileDetached: 0,
    destroyedInstances: 0,
    destroyedApplications: 0,
    runLoopCalls: 0,
  };

  window.fmrEmberCounters = counters;

  const registry = new ModuleRegistry({ id: 'ember-browser-host' });

  registry.registerMany([
    manifest('catalog-v1', { major: 1, minor: 0, patch: 0 }),
    manifest('catalog-v2', { major: 2, minor: 0, patch: 0 }),
    manifest('catalog-fail', { major: 3, minor: 0, patch: 0 }),
  ]);

  const loaders = new ModuleLoaderRegistry();
  const loader: ModuleLoader = {
    id: 'ember-fixture-loader',
    contractVersion: 1,
    async load(request) {
      const release = ARTIFACTS.get(request.manifest.artifact.id);

      if (!release) {
        throw new Error(`Unknown Ember fixture artifact '${request.manifest.artifact.id}'`);
      }

      return {
        manifest: request.manifest,
        value: { createFMRModule: () => createFMRModule(release, counters) },
      };
    },
  };

  loaders.register(loader);

  const adapters = new ModuleAdapterRegistry();

  adapters.register(
    createEmberModuleAdapter({
      run(callback) {
        counters.runLoopCalls += 1;
        callback();
      },
    }),
  );

  const runtime = new FMRRuntime({
    runtimeId: 'ember-browser-host',
    loaders,
    adapters,
  });

  let activated = false;
  let shutDown = false;

  function createPlan(version: SemanticVersion): ResolvedPlan {
    const request: ModuleRequest = { moduleId: MODULE_ID, version: exactVersion(version) };

    return createResolutionPlan(registry.snapshot(), [request], {
      revision: `ember-browser-${version.major}`,
    });
  }

  async function activate(): Promise<void> {
    if (activated || shutDown) {
      return;
    }

    await runtime.activate(createPlan({ major: 1, minor: 0, patch: 0 }), {
      mountTargets: new Map([[MODULE_ID, { id: 'ember-catalog-slot', value: target }]]),
    });

    activated = true;
    activateButton.disabled = true;
    replaceButton.disabled = false;
    failReplaceButton.disabled = false;
    shutdownButton.disabled = false;
    status.textContent = 'Ember catalog v1 active';
  }

  async function replace(): Promise<void> {
    if (!activated || shutDown) {
      return;
    }

    await runtime.replace(createPlan({ major: 2, minor: 0, patch: 0 }));
    replaceButton.disabled = true;
    status.textContent = 'Ember catalog v2 active';
  }

  async function failReplace(): Promise<void> {
    if (!activated || shutDown) {
      return;
    }

    await runtime.replace(createPlan({ major: 3, minor: 0, patch: 0 }));
  }

  async function shutdown(): Promise<void> {
    if (shutDown) {
      return;
    }

    const reports = await runtime.shutdown();
    const failures = reports.reduce((total, report) => total + report.failures.length, 0);

    shutDown = true;
    activateButton.disabled = true;
    replaceButton.disabled = true;
    failReplaceButton.disabled = true;
    shutdownButton.disabled = true;
    status.textContent =
      failures === 0
        ? 'Ember runtime shut down'
        : `Ember runtime shut down with ${failures} cleanup failure(s)`;
  }

  function reportFailure(error: unknown): void {
    status.textContent = error instanceof Error ? error.message : 'Ember runtime operation failed';
  }

  activateButton.addEventListener('click', () => {
    activate().catch(reportFailure);
  });
  replaceButton.addEventListener('click', () => {
    replace().catch(reportFailure);
  });
  failReplaceButton.addEventListener('click', () => {
    failReplace().catch(reportFailure);
  });
  shutdownButton.addEventListener('click', () => {
    shutdown().catch(reportFailure);
  });

  status.textContent = 'Ember runtime ready';
}

start();
