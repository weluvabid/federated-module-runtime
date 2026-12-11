import type * as React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import * as Vue from 'vue';
import * as SvelteRuntime from 'svelte';
import {
  createResolutionPlan,
  FMRRuntime,
  ModuleAdapterRegistry,
  ModuleLoaderRegistry,
  ModuleRegistry,
} from '@federated-module-runtime/core';
import type {
  LoadedModule,
  ModuleLoader,
  ModuleManifest,
  ModuleRequest,
  MountTarget,
  RuntimeEvent,
  SemanticVersion,
} from '@federated-module-runtime/contracts';
import { createReactModuleAdapter } from '@federated-module-runtime/react';
import { createVueModuleAdapter } from '@federated-module-runtime/vue';
import { createSvelteModuleAdapter } from '@federated-module-runtime/svelte';
import './style.css';

const REACT_MODULE_ID = 'demo.react-catalog';
const VUE_MODULE_ID = 'demo.vue-activity';
const SVELTE_MODULE_ID = 'demo.svelte-insights';
const LOADER_ID = 'vite-esm-chunks';
const INTEGRITY = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const POLICY_REVISION = 'golden-path-v1';

const VERSION_1: SemanticVersion = { major: 1, minor: 0, patch: 0 };
const VERSION_2: SemanticVersion = { major: 2, minor: 0, patch: 0 };

const artifacts: Readonly<Record<string, () => Promise<unknown>>> = {
  'react-catalog-v1': () => import('./modules/react-v1'),
  'react-catalog-v2': () => import('./modules/react-v2'),
  'vue-activity': () => import('./modules/vue'),
  'svelte-insights': () => import('./modules/svelte'),
};

function manifest(
  id: string,
  version: SemanticVersion,
  artifactId: string,
  adapterId: string,
): ModuleManifest {
  return {
    manifestVersion: 1,
    contractVersion: 1,
    id,
    version,
    artifact: { id: artifactId, integrity: INTEGRITY },
    loader: { id: LOADER_ID },
    adapter: { id: adapterId },
    dependencies: [],
  };
}

function exactVersion(version: SemanticVersion) {
  return {
    lower: { version, inclusive: true },
    upper: { version, inclusive: true },
  };
}

function requireElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);

  if (!(element instanceof HTMLElement)) {
    throw new Error(`Demo host is missing required element '#${id}'`);
  }

  return element as T;
}

const status = requireElement<HTMLElement>('runtime-status');
const activateButton = requireElement<HTMLButtonElement>('activate');
const replaceButton = requireElement<HTMLButtonElement>('replace');
const shutdownButton = requireElement<HTMLButtonElement>('shutdown');
const reactVersion = requireElement<HTMLElement>('react-version');
const eventList = requireElement<HTMLOListElement>('runtime-events');
const eventCount = requireElement<HTMLElement>('event-count');

const registry = new ModuleRegistry({ id: 'fmr-golden-path-registry' });

registry.registerMany([
  manifest(REACT_MODULE_ID, VERSION_1, 'react-catalog-v1', 'react-dom'),
  manifest(REACT_MODULE_ID, VERSION_2, 'react-catalog-v2', 'react-dom'),
  manifest(VUE_MODULE_ID, VERSION_1, 'vue-activity', 'vue-dom'),
  manifest(SVELTE_MODULE_ID, VERSION_1, 'svelte-insights', 'svelte-dom'),
]);

const loader: ModuleLoader = {
  id: LOADER_ID,
  contractVersion: 1,
  async load(request, signal): Promise<LoadedModule> {
    if (signal.aborted) {
      throw signal.reason ?? new DOMException('Artifact loading was aborted', 'AbortError');
    }

    const loadArtifact = artifacts[request.manifest.artifact.id];

    if (!loadArtifact) {
      throw new Error(`No Vite artifact is registered for '${request.manifest.artifact.id}'`);
    }

    const namespace = await loadArtifact();

    if (signal.aborted) {
      throw signal.reason ?? new DOMException('Artifact loading was aborted', 'AbortError');
    }

    return { manifest: request.manifest, value: namespace };
  },
};

const loaders = new ModuleLoaderRegistry();

loaders.register(loader);

const adapters = new ModuleAdapterRegistry();

adapters.register(
  createReactModuleAdapter<React.ReactNode>({
    runtime: {
      createRoot(container) {
        return createRoot(container);
      },
      flushSync,
    },
  }),
);
adapters.register(createVueModuleAdapter({ runtime: Vue }));
adapters.register(createSvelteModuleAdapter({ runtime: SvelteRuntime }));

const runtime = new FMRRuntime({
  runtimeId: 'fmr-golden-path',
  loaders,
  adapters,
  maxEvents: 120,
  maxTraces: 24,
});

const mountTargets = new Map<string, MountTarget>([
  [REACT_MODULE_ID, { id: 'react-catalog-slot', value: requireElement('react-target') }],
  [VUE_MODULE_ID, { id: 'vue-activity-slot', value: requireElement('vue-target') }],
  [SVELTE_MODULE_ID, { id: 'svelte-insights-slot', value: requireElement('svelte-target') }],
]);

function createPlan(requests: readonly ModuleRequest[]) {
  return createResolutionPlan(registry.snapshot(), requests, {
    revision: POLICY_REVISION,
  });
}

function setStatus(message: string, error = false): void {
  status.textContent = message;
  status.dataset['state'] = error ? 'error' : 'ready';
}

let busy = false;
let started = false;
let active = false;
let shutDown = false;
let currentReactVersion: 1 | 2 = 1;
let reactGeneration = 1;
let renderedEvents = 0;

function updateControls(): void {
  activateButton.disabled = busy || started || shutDown;
  replaceButton.disabled = busy || !active || shutDown;
  shutdownButton.disabled = busy || !started || shutDown;
  replaceButton.textContent =
    currentReactVersion === 1 ? 'Replace React with v2' : 'Restore React v1';
}

function appendEvent(event: RuntimeEvent): void {
  if (renderedEvents === 0) {
    eventList.replaceChildren();
  }

  const item = document.createElement('li');

  item.className = 'event-row';

  const sequence = document.createElement('span');

  sequence.className = 'event-sequence';
  sequence.textContent = String(event.sequence).padStart(3, '0');

  const operation = document.createElement('span');

  operation.className = 'event-operation';
  operation.textContent = `${event.operation}.${event.phase}`;

  const module = document.createElement('span');

  module.className = 'event-module';
  module.textContent = `${event.moduleId ?? 'runtime'}${
    event.generation === undefined ? '' : ` · gen ${event.generation}`
  }`;

  const outcome = document.createElement('span');

  outcome.className = 'event-outcome';
  outcome.dataset['outcome'] = event.outcome;
  outcome.textContent = event.outcome;

  item.append(sequence, operation, module, outcome);
  eventList.append(item);

  renderedEvents += 1;
  eventCount.textContent = `${renderedEvents} event${renderedEvents === 1 ? '' : 's'}`;
}

runtime.diagnostics.subscribe(appendEvent);

async function activateAll(): Promise<void> {
  if (busy || started || shutDown) {
    return;
  }

  busy = true;
  started = true;
  updateControls();
  setStatus('Resolving and activating three modules…');

  try {
    requireElement('react-target').replaceChildren();
    requireElement('vue-target').replaceChildren();
    requireElement('svelte-target').replaceChildren();

    const plan = createPlan([
      { moduleId: REACT_MODULE_ID, version: exactVersion(VERSION_1) },
      { moduleId: VUE_MODULE_ID, version: exactVersion(VERSION_1) },
      { moduleId: SVELTE_MODULE_ID, version: exactVersion(VERSION_1) },
    ]);

    await runtime.activate(plan, { mountTargets });
    active = true;
    reactVersion.textContent = 'v1 · generation 1';
    setStatus('Three framework modules are active in one FMR runtime.');
  } catch (error) {
    setStatus(
      error instanceof Error
        ? error.message
        : 'Module activation failed. Inspect the event stream.',
      true,
    );
  } finally {
    busy = false;
    updateControls();
  }
}

async function replaceReact(): Promise<void> {
  if (busy || !active || shutDown) {
    return;
  }

  busy = true;
  updateControls();
  const nextVersion = currentReactVersion === 1 ? 2 : 1;

  setStatus(`Staging React release v${nextVersion}…`);

  try {
    const version = nextVersion === 1 ? VERSION_1 : VERSION_2;
    const plan = createPlan([{ moduleId: REACT_MODULE_ID, version: exactVersion(version) }]);

    await runtime.replace(plan);
    currentReactVersion = nextVersion;
    reactGeneration += 1;
    reactVersion.textContent = `v${nextVersion} · generation ${reactGeneration}`;
    setStatus(
      `React release v${nextVersion} published. Vue and Svelte kept their active generations.`,
    );
  } catch (error) {
    setStatus(
      error instanceof Error
        ? error.message
        : 'React replacement failed. Inspect the event stream.',
      true,
    );
  } finally {
    busy = false;
    updateControls();
  }
}

async function shutdown(): Promise<void> {
  if (busy || !started || shutDown) {
    return;
  }

  busy = true;
  updateControls();
  setStatus('Releasing active generations and shutting down…');

  try {
    const reports = await runtime.shutdown();
    const failures = reports.reduce((total, report) => total + report.failures.length, 0);

    shutDown = true;
    active = false;
    setStatus(
      failures === 0
        ? 'Runtime shut down. All module generations released.'
        : `Runtime shut down with ${failures} cleanup failure(s). See the lifecycle stream.`,
      failures > 0,
    );
    reactVersion.textContent = 'released';
  } catch (error) {
    setStatus(
      error instanceof Error ? error.message : 'Runtime shutdown failed. Retry shutdown.',
      true,
    );
  } finally {
    busy = false;
    updateControls();
  }
}

activateButton.addEventListener('click', async () => {
  await activateAll();
});
replaceButton.addEventListener('click', async () => {
  await replaceReact();
});
shutdownButton.addEventListener('click', async () => {
  await shutdown();
});

updateControls();
setStatus('Ready to activate');
