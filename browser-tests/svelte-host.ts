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
import * as SvelteRuntime from 'svelte';
import { createSvelteModuleAdapter } from '../packages/svelte/src/index.js';
import Catalog from './fixtures/svelte/Catalog.svelte';

interface SvelteCounters {
  mounted: number;
  mountedWhileDetached: number;
  unmounted: number;
}

declare global {
  interface Window {
    fmrSvelteCounters?: SvelteCounters;
  }
}

const MODULE_ID = 'app.svelte-catalog';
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
    loader: { id: 'svelte-fixture-loader' },
    adapter: { id: 'svelte-dom' },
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
    throw new Error(`Svelte browser fixture is missing required element '${selector}'`);
  }

  return element;
}

function createFMRModule(release: string) {
  return {
    initialize() {},
    dispose() {},
    getComponent() {
      if (release === 'broken') {
        throw new Error('Svelte root component preparation failed');
      }

      return Catalog;
    },
    getProps() {
      return { release };
    },
    getContext() {
      return new Map([['catalog-release', release]]);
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

  window.fmrSvelteCounters = { mounted: 0, mountedWhileDetached: 0, unmounted: 0 };

  const registry = new ModuleRegistry({ id: 'svelte-browser-host' });

  registry.registerMany([
    manifest('catalog-v1', { major: 1, minor: 0, patch: 0 }),
    manifest('catalog-v2', { major: 2, minor: 0, patch: 0 }),
    manifest('catalog-fail', { major: 3, minor: 0, patch: 0 }),
  ]);

  const loaders = new ModuleLoaderRegistry();
  const loader: ModuleLoader = {
    id: 'svelte-fixture-loader',
    contractVersion: 1,
    async load(request) {
      const release = ARTIFACTS.get(request.manifest.artifact.id);

      if (!release) {
        throw new Error(`Unknown Svelte fixture artifact '${request.manifest.artifact.id}'`);
      }

      return {
        manifest: request.manifest,
        value: { createFMRModule: () => createFMRModule(release) },
      };
    },
  };

  loaders.register(loader);

  const adapters = new ModuleAdapterRegistry();

  adapters.register(createSvelteModuleAdapter({ runtime: SvelteRuntime }));

  const runtime = new FMRRuntime({
    runtimeId: 'svelte-browser-host',
    loaders,
    adapters,
  });

  let activated = false;
  let shutDown = false;

  function createPlan(version: SemanticVersion): ResolvedPlan {
    const request: ModuleRequest = { moduleId: MODULE_ID, version: exactVersion(version) };

    return createResolutionPlan(registry.snapshot(), [request], {
      revision: `svelte-browser-${version.major}`,
    });
  }

  async function activate(): Promise<void> {
    if (activated || shutDown) {
      return;
    }

    await runtime.activate(createPlan({ major: 1, minor: 0, patch: 0 }), {
      mountTargets: new Map([[MODULE_ID, { id: 'svelte-catalog-slot', value: target }]]),
    });

    activated = true;
    activateButton.disabled = true;
    replaceButton.disabled = false;
    failReplaceButton.disabled = false;
    shutdownButton.disabled = false;
    status.textContent = 'Svelte catalog v1 active';
  }

  async function replace(): Promise<void> {
    if (!activated || shutDown) {
      return;
    }

    await runtime.replace(createPlan({ major: 2, minor: 0, patch: 0 }));
    replaceButton.disabled = true;
    status.textContent = 'Svelte catalog v2 active';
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
        ? 'Svelte runtime shut down'
        : `Svelte runtime shut down with ${failures} cleanup failure(s)`;
  }

  function reportFailure(error: unknown): void {
    status.textContent = error instanceof Error ? error.message : 'Svelte runtime operation failed';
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

  status.textContent = 'Svelte runtime ready';
}

start();
