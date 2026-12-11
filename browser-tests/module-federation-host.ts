import type {
  ModuleManifest,
  ModuleRequest,
  ResolvedPlan,
  SemanticVersion,
} from '../packages/contracts/src/index.js';
import type { WebpackRemoteContainer } from '../packages/webpack/src/index.js';
import {
  createResolutionPlan,
  FMRRuntime,
  ModuleAdapterRegistry,
  ModuleLoaderRegistry,
  ModuleRegistry,
} from '../packages/core/src/index.js';
import { createDOMModuleAdapter } from '../packages/dom/src/index.js';
import { createWebpackModuleLoader } from '../packages/webpack/src/index.js';

declare global {
  interface Window {
    fmrCatalogRemote?: WebpackRemoteContainer;
    fmrWebpackShareScope?: object;
    fmrInitializeWebpackSharing?: () => void | Promise<void>;
  }
}

const MODULE_ID = 'app.catalog';
const ARTIFACTS = new Set(['catalog-v1', 'catalog-v2']);
const INTEGRITY = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

function manifest(artifactId: string, version: SemanticVersion): ModuleManifest {
  return {
    manifestVersion: 1,
    contractVersion: 1,
    id: MODULE_ID,
    version,
    artifact: { id: artifactId, integrity: INTEGRITY },
    loader: { id: 'webpack-mf' },
    adapter: { id: 'browser-dom' },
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
    throw new Error(`Module Federation host is missing required element '${selector}'`);
  }

  return element;
}

export function start(document: Document = window.document): void {
  const target = requireElement<HTMLElement>(document, '#module-slot');
  const status = requireElement<HTMLElement>(document, '#runtime-status');
  const activateButton = requireElement<HTMLButtonElement>(document, '#activate');
  const replaceButton = requireElement<HTMLButtonElement>(document, '#replace');
  const shutdownButton = requireElement<HTMLButtonElement>(document, '#shutdown');
  const eventList = requireElement<HTMLOListElement>(document, '#runtime-events');
  const container = window.fmrCatalogRemote;
  const shareScope = window.fmrWebpackShareScope;
  const initializeWebpackSharing = window.fmrInitializeWebpackSharing;

  if (!container) {
    throw new Error('Webpack remote container fmrCatalogRemote was not loaded');
  }

  if (!shareScope || !initializeWebpackSharing) {
    throw new Error('Webpack host share-scope runtime was not initialized');
  }

  let shareScopeInitialized = false;

  const registry = new ModuleRegistry({ id: 'webpack-mf-browser-host' });

  registry.registerMany([
    manifest('catalog-v1', { major: 1, minor: 0, patch: 0 }),
    manifest('catalog-v2', { major: 2, minor: 0, patch: 0 }),
  ]);

  const loaders = new ModuleLoaderRegistry();

  loaders.register(
    createWebpackModuleLoader({
      resolve({ manifest: selected }) {
        const artifactId = selected.artifact.id;

        if (!ARTIFACTS.has(artifactId)) {
          throw new Error(`Webpack host does not recognize artifact '${artifactId}'`);
        }

        return {
          container,
          exposedModule: `./${artifactId}`,
          shareScope,
        };
      },
      async initializeSharing() {
        await initializeWebpackSharing();
        shareScopeInitialized = true;
      },
    }),
  );

  const adapters = new ModuleAdapterRegistry();

  adapters.register(createDOMModuleAdapter());

  const runtime = new FMRRuntime({
    runtimeId: 'webpack-mf-browser-host',
    loaders,
    adapters,
  });

  const stopEventSubscription = runtime.diagnostics.subscribe((event) => {
    const item = document.createElement('li');

    item.dataset['operation'] = event.operation;
    item.dataset['phase'] = event.phase;
    item.textContent = `${event.operation}.${event.phase}: ${event.outcome}${
      event.moduleId === undefined ? '' : ` (${event.moduleId})`
    }`;
    eventList.append(item);
  });

  let activated = false;
  let shutDown = false;

  function createPlan(version: SemanticVersion): ResolvedPlan {
    const request: ModuleRequest = { moduleId: MODULE_ID, version: exactVersion(version) };

    return createResolutionPlan(registry.snapshot(), [request], {
      revision: `webpack-mf-host-${version.major}`,
    });
  }

  async function activate(): Promise<void> {
    if (activated || shutDown) {
      return;
    }

    await runtime.activate(createPlan({ major: 1, minor: 0, patch: 0 }), {
      mountTargets: new Map([[MODULE_ID, { id: 'catalog-slot', value: target }]]),
    });
    activated = true;
    activateButton.disabled = true;
    replaceButton.disabled = false;
    shutdownButton.disabled = false;
    status.dataset['shareScopeInitialized'] = String(shareScopeInitialized);
    status.textContent = 'Catalog v1 active';
  }

  async function replace(): Promise<void> {
    if (!activated || shutDown) {
      return;
    }

    await runtime.replace(createPlan({ major: 2, minor: 0, patch: 0 }));
    replaceButton.disabled = true;
    status.textContent = 'Catalog v2 active';
  }

  async function shutdown(): Promise<void> {
    if (shutDown) {
      return;
    }

    const reports = await runtime.shutdown();
    const cleanupFailures = reports.reduce((total, report) => total + report.failures.length, 0);

    shutDown = true;
    stopEventSubscription();
    activateButton.disabled = true;
    replaceButton.disabled = true;
    shutdownButton.disabled = true;
    status.textContent =
      cleanupFailures === 0
        ? 'Runtime shut down'
        : `Runtime shut down with ${cleanupFailures} cleanup failure(s)`;
    status.dataset['state'] = cleanupFailures === 0 ? 'success' : 'warning';
  }

  function reportFailure(error: unknown): void {
    status.textContent = error instanceof Error ? error.message : 'Runtime operation failed';
    status.dataset['state'] = 'error';
  }

  activateButton.addEventListener('click', () => {
    activate().catch(reportFailure);
  });
  replaceButton.addEventListener('click', () => {
    replace().catch(reportFailure);
  });
  shutdownButton.addEventListener('click', () => {
    shutdown().catch(reportFailure);
  });

  status.textContent = 'Runtime ready';
}

start();
