import type {
  ModuleManifest,
  ModuleRequest,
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
import { createDOMModuleAdapter } from '../packages/dom/src/index.js';
import { createESMModuleLoader } from '../packages/esm-loader/src/index.js';
import { instrumentRuntimeDiagnostics } from '../packages/opentelemetry/src/index.js';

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
    loader: { id: 'native-esm' },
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
    throw new Error(`browser host is missing required element '${selector}'`);
  }

  return element;
}

export interface BrowserHost {
  activate(): Promise<void>;
  replace(): Promise<void>;
  shutdown(): Promise<void>;
}

export function start(document: Document = window.document): BrowserHost {
  const target = requireElement<HTMLElement>(document, '#module-slot');
  const status = requireElement<HTMLElement>(document, '#runtime-status');
  const activateButton = requireElement<HTMLButtonElement>(document, '#activate');
  const replaceButton = requireElement<HTMLButtonElement>(document, '#replace');
  const shutdownButton = requireElement<HTMLButtonElement>(document, '#shutdown');
  const eventList = requireElement<HTMLOListElement>(document, '#runtime-events');

  const registry = new ModuleRegistry({ id: 'browser-host' });

  registry.registerMany([
    manifest('catalog-v1', { major: 1, minor: 0, patch: 0 }),
    manifest('catalog-v2', { major: 2, minor: 0, patch: 0 }),
  ]);

  const loaders = new ModuleLoaderRegistry();

  loaders.register(
    createESMModuleLoader({
      resolve({ manifest: selected }) {
        const artifactId = selected.artifact.id;

        if (!ARTIFACTS.has(artifactId)) {
          throw new Error(`browser host does not recognize artifact '${artifactId}'`);
        }

        // Exercise both native URL resolution and the browser's import-map resolution path.
        // The first artifact intentionally uses a bare specifier mapped by the host document.
        return artifactId === 'catalog-v1'
          ? `fmr-catalog/${artifactId}.js`
          : new URL(
              `/browser-tests/fixtures/native-esm/modules/${artifactId}.js`,
              document.baseURI,
            );
      },
    }),
  );

  const adapters = new ModuleAdapterRegistry();

  adapters.register(createDOMModuleAdapter());

  const runtime = new FMRRuntime({
    runtimeId: 'browser-host',
    loaders,
    adapters,
  });

  // The host owns SDK/provider/exporter configuration. This bridge uses the host's global
  // OpenTelemetry provider when one is installed and remains a no-op when none is configured.
  const stopTelemetry = instrumentRuntimeDiagnostics(runtime.diagnostics);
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
      revision: `browser-host-${version.major}`,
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
    stopTelemetry();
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
  status.dataset['telemetry'] = 'bridge-attached';

  return Object.freeze({ activate, replace, shutdown });
}
