import type * as React from 'react';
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
  ModuleId,
  MountTarget,
  RuntimeEvent,
  SemanticVersion,
} from '@federated-module-runtime/contracts';
import './style.css';

const REACT_MODULE_ID = 'demo.react-catalog';
const VUE_MODULE_ID = 'demo.vue-activity';
const SVELTE_MODULE_ID = 'demo.svelte-insights';
const LOADER_ID = 'vite-esm-chunks';
const INTEGRITY = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const POLICY_REVISION = 'golden-path-v1';
const MAX_EVENTS = 120;

const VERSION_1: SemanticVersion = { major: 1, minor: 0, patch: 0 };
const VERSION_2: SemanticVersion = { major: 2, minor: 0, patch: 0 };

type ModuleKey = 'react' | 'vue' | 'svelte';

interface DemoModule {
  readonly key: ModuleKey;
  readonly id: ModuleId;
  readonly adapterId: string;
  readonly targetId: string;
  readonly title: string;
}

const modules: readonly DemoModule[] = [
  {
    key: 'react',
    id: REACT_MODULE_ID,
    adapterId: 'react-dom',
    targetId: 'react-target',
    title: 'React Catalog',
  },
  {
    key: 'vue',
    id: VUE_MODULE_ID,
    adapterId: 'vue-dom',
    targetId: 'vue-target',
    title: 'Vue Activity',
  },
  {
    key: 'svelte',
    id: SVELTE_MODULE_ID,
    adapterId: 'svelte-dom',
    targetId: 'svelte-target',
    title: 'Svelte Insights',
  },
];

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
const runtimeDot = requireElement<HTMLElement>('runtime-dot');
const activateButton = requireElement<HTMLButtonElement>('activate');
const replaceButton = requireElement<HTMLButtonElement>('replace');
const shutdownButton = requireElement<HTMLButtonElement>('shutdown');
const eventList = requireElement<HTMLDivElement>('runtime-events');
const eventCount = requireElement<HTMLElement>('event-count');
const eventEmpty = requireElement<HTMLElement>('event-empty');
const eventFilter = requireElement<HTMLSelectElement>('event-filter');
const eventRetention = requireElement<HTMLElement>('event-retention');

const moduleElements = new Map<
  ModuleKey,
  {
    readonly activate: HTMLButtonElement;
    readonly dispose: HTMLButtonElement;
    readonly version: HTMLElement;
    readonly target: HTMLElement;
    readonly placeholder: HTMLElement;
  }
>(
  modules.map(
    ({ key, targetId }) =>
      [
        key,
        {
          activate: requireElement<HTMLButtonElement>(`${key}-activate`),
          dispose: requireElement<HTMLButtonElement>(`${key}-dispose`),
          version: requireElement<HTMLElement>(`${key}-version`),
          target: requireElement<HTMLElement>(targetId),
          placeholder: requireElement<HTMLElement>(`${key}-placeholder`),
        },
      ] as const,
  ),
);

function getModuleElements(key: ModuleKey) {
  const elements = moduleElements.get(key);

  if (!elements) {
    throw new Error(`Demo host is missing elements for '${key}'`);
  }

  return elements;
}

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

let adapters = new ModuleAdapterRegistry();
let adapterLoads = new Map<string, Promise<void>>();

/** Framework runtimes and adapters load only when their first module is activated. */
function ensureAdapter(adapterId: string): Promise<void> {
  const existing = adapterLoads.get(adapterId);

  if (existing) {
    return existing;
  }

  const loading = (async () => {
    switch (adapterId) {
      case 'react-dom': {
        const [ReactDOMClient, ReactDOM, adapter] = await Promise.all([
          import('react-dom/client'),
          import('react-dom'),
          import('@federated-module-runtime/react'),
        ]);

        adapters.register(
          adapter.createReactModuleAdapter<React.ReactNode>({
            runtime: {
              createRoot(container) {
                return ReactDOMClient.createRoot(container);
              },
              flushSync: ReactDOM.flushSync,
            },
          }),
        );
        break;
      }
      case 'vue-dom': {
        const [VueRuntime, adapter] = await Promise.all([
          import('vue'),
          import('@federated-module-runtime/vue'),
        ]);

        adapters.register(adapter.createVueModuleAdapter({ runtime: VueRuntime }));
        break;
      }
      case 'svelte-dom': {
        const [SvelteRuntime, adapter] = await Promise.all([
          import('svelte'),
          import('@federated-module-runtime/svelte'),
        ]);

        adapters.register(adapter.createSvelteModuleAdapter({ runtime: SvelteRuntime }));
        break;
      }
      default:
        throw new Error(`No adapter loader is registered for '${adapterId}'`);
    }
  })();

  const trackedLoading = loading.catch((error: unknown) => {
    adapterLoads.delete(adapterId);
    throw error;
  });

  adapterLoads.set(adapterId, trackedLoading);

  return trackedLoading;
}

function createRuntime(): FMRRuntime {
  return new FMRRuntime({
    runtimeId: 'fmr-golden-path',
    loaders,
    adapters,
    maxEvents: MAX_EVENTS,
    maxTraces: 24,
  });
}

let runtime = createRuntime();

const mountTargets = new Map<ModuleId, MountTarget>(
  modules.map(
    ({ id, key }) =>
      [id, { id: `${key}-module-slot`, value: getModuleElements(key).target }] as const,
  ),
);

function getMountTarget(moduleId: ModuleId): MountTarget {
  const target = mountTargets.get(moduleId);

  if (!target) {
    throw new Error(`No mount target is registered for '${moduleId}'`);
  }

  return target;
}

function createPlan(requests: readonly ModuleRequest[]) {
  return createResolutionPlan(registry.snapshot(), requests, {
    revision: POLICY_REVISION,
  });
}

let busyOperations = 0;
let currentReactVersion: 1 | 2 = 1;
let currentFilter = 'all';
const eventBuffer: RuntimeEvent[] = [];
let unsubscribeDiagnostics: (() => void) | undefined;

function setStatus(message: string, state: 'ready' | 'running' | 'failed' = 'ready'): void {
  const messageNode = status.lastElementChild;

  if (messageNode) {
    messageNode.textContent = message;
  }

  runtimeDot.dataset['state'] = state;
  status.setAttribute('aria-busy', String(state === 'running'));
}

function isCurrentInstanceActive(moduleId: ModuleId): boolean {
  return runtime
    .snapshot()
    .instances.some(
      (instance) =>
        instance.moduleId === moduleId &&
        instance.ownership === 'current' &&
        (instance.state === 'ready' || instance.state === 'mounted'),
    );
}

function updateControls(): void {
  const snapshot = runtime.snapshot();
  const currentInstances = new Map(
    snapshot.instances
      .filter((instance) => instance.ownership === 'current')
      .map((instance) => [instance.moduleId, instance] as const),
  );
  const busy = busyOperations > 0;
  const allActive = modules.every(({ id }) => {
    const state = currentInstances.get(id)?.state;

    return state === 'ready' || state === 'mounted';
  });
  const anyActive = modules.some(({ id }) => {
    const state = currentInstances.get(id)?.state;

    return state === 'ready' || state === 'mounted';
  });

  activateButton.disabled = busy || allActive;
  replaceButton.disabled = busy || !isCurrentInstanceActive(REACT_MODULE_ID);
  shutdownButton.disabled = busy || (!anyActive && snapshot.sequence === 0);

  for (const module of modules) {
    const instance = currentInstances.get(module.id);
    const active = instance?.state === 'ready' || instance?.state === 'mounted';
    const elements = getModuleElements(module.key);

    elements.activate.disabled = busy || active;
    elements.dispose.disabled = busy || !instance;

    if (module.key === 'react' && active) {
      elements.version.textContent = `v${currentReactVersion} · gen ${instance.generation}`;
      elements.version.className = 'badge badge-neutral badge-sm whitespace-nowrap';
    } else if (active) {
      elements.version.textContent = `active · gen ${instance.generation}`;
      elements.version.className = 'badge badge-neutral badge-sm whitespace-nowrap';
    } else if (instance?.state === 'failed') {
      elements.version.textContent = 'failed';
      elements.version.className = 'badge badge-neutral badge-sm whitespace-nowrap';
    } else {
      elements.version.textContent = 'inactive';
      elements.version.className = 'badge badge-ghost badge-sm whitespace-nowrap';
    }
  }

  replaceButton.textContent =
    currentReactVersion === 1 ? 'Replace React with v2' : 'Restore React v1';
}

function setModulePlaceholder(module: DemoModule, visible: boolean): void {
  getModuleElements(module.key).placeholder.hidden = !visible;
}

function formatTimestamp(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
  }).format(timestamp);
}

function eventMatchesFilter(event: RuntimeEvent): boolean {
  if (currentFilter === 'all') {
    return true;
  }

  if (currentFilter === 'failure') {
    return event.outcome !== 'success';
  }

  // Operation filters (activate/replace/dispose) and phase filters (mount/update)
  // are distinct fields in RuntimeEvent. Match the selected category against both.
  return event.operation === currentFilter || event.phase === currentFilter;
}

function createEventItem(event: RuntimeEvent): HTMLElement {
  const item = document.createElement('article');
  const time = document.createElement('time');
  const panel = document.createElement('div');
  const heading = document.createElement('div');
  const title = document.createElement('strong');
  const badge = document.createElement('span');
  const metadata = document.createElement('p');
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  const pre = document.createElement('pre');

  item.className =
    'event-card card w-full min-w-0 rounded-xl border border-base-300 bg-base-100 shadow-sm';
  time.className = 'event-time mb-2 block text-[10px] text-base-content/70';
  time.dateTime = new Date(event.timestamp).toISOString();
  time.textContent = formatTimestamp(event.timestamp);
  panel.className = 'card-body gap-2 p-3 sm:p-4';
  heading.className = 'event-heading';
  title.className = 'text-xs font-bold';
  title.textContent = `${event.operation} · ${event.phase}`;
  badge.className = 'badge badge-neutral badge-xs';
  badge.textContent = event.outcome;
  heading.append(title, badge);
  metadata.className = 'm-0 break-all text-[10px] leading-[1.6] text-base-content/70';
  metadata.textContent = [
    `#${String(event.sequence).padStart(3, '0')}`,
    event.moduleId ?? 'runtime',
    event.generation === undefined ? undefined : `generation ${event.generation}`,
    event.artifactId,
    event.durationMs === undefined ? undefined : `${event.durationMs.toFixed(2)} ms`,
  ]
    .filter(Boolean)
    .join(' · ');
  summary.textContent = 'Inspect event details';
  details.className = 'event-detail';
  details.append(summary);

  const detail = {
    runtimeId: event.runtimeId,
    traceId: event.traceId,
    spanId: event.spanId,
    ...(event.parentSpanId === undefined ? {} : { parentSpanId: event.parentSpanId }),
    operationId: event.operationId,
    timestamp: new Date(event.timestamp).toISOString(),
    ...(event.error === undefined
      ? {}
      : {
          error: {
            code: event.error.code,
            origin: event.error.origin,
            message: event.error.message,
            phase: event.error.phase,
            retryable: event.error.retryable,
            cause: event.error.cause === undefined ? undefined : String(event.error.cause),
          },
        }),
  };

  pre.textContent = JSON.stringify(detail, null, 2);
  details.append(pre);
  panel.append(time, heading, metadata, details);
  item.append(panel);

  return item;
}

function renderEvents(): void {
  const events = eventBuffer;
  const visible = events.filter(eventMatchesFilter).slice().reverse();
  const fragment = document.createDocumentFragment();

  if (visible.length === 0) {
    eventEmpty.hidden = false;
    eventEmpty.textContent =
      events.length === 0
        ? 'Activate a module to see its lifecycle events.'
        : 'No events match this filter.';
  } else {
    eventEmpty.hidden = true;
    visible.forEach((event) => {
      fragment.append(createEventItem(event));
    });
  }

  eventList.replaceChildren(fragment);
  eventCount.textContent = `${visible.length} / ${events.length} events`;

  const dropped = runtime.snapshot().droppedEvents;

  eventRetention.hidden = dropped === 0;
  eventRetention.textContent =
    dropped === 0
      ? ''
      : `${dropped} older event${dropped === 1 ? '' : 's'} dropped by the runtime's bounded ${MAX_EVENTS}-event history.`;
}

function attachDiagnostics(): void {
  unsubscribeDiagnostics?.();
  eventBuffer.length = 0;
  unsubscribeDiagnostics = runtime.diagnostics.subscribe((event) => {
    eventBuffer.push(event);

    if (eventBuffer.length > MAX_EVENTS) {
      eventBuffer.shift();
    }

    renderEvents();
  });
  renderEvents();
}

attachDiagnostics();

async function runOperation<T>(label: string, operation: () => Promise<T>): Promise<T | undefined> {
  busyOperations += 1;
  setStatus(label, 'running');
  updateControls();

  try {
    return await operation();
  } catch (error) {
    setStatus(
      error instanceof Error ? error.message : 'Runtime operation failed. Inspect runtime events.',
      'failed',
    );

    return undefined;
  } finally {
    busyOperations -= 1;
    updateControls();
    renderEvents();
  }
}

async function activateModule(module: DemoModule): Promise<void> {
  await runOperation(`Loading ${module.title} framework and activating module…`, async () => {
    await ensureAdapter(module.adapterId);
    const version = module.key === 'react' && currentReactVersion === 2 ? VERSION_2 : VERSION_1;
    const plan = createPlan([{ moduleId: module.id, version: exactVersion(version) }]);

    try {
      await runtime.activate(plan, {
        mountTargets: new Map([[module.id, getMountTarget(module.id)]]),
      });
      setModulePlaceholder(module, false);
    } catch (error) {
      if (!isCurrentInstanceActive(module.id)) {
        setModulePlaceholder(module, true);
      }

      throw error;
    }

    const generation = runtime
      .inspect(module.id)
      .find((instance) => instance.ownership === 'current')?.generation;

    setStatus(`${module.title} activated in generation ${generation ?? '—'}.`);
  });
}

async function activateAll(): Promise<void> {
  await runOperation('Loading framework adapters and activating modules…', async () => {
    const inactiveModules = modules.filter(({ id }) => !isCurrentInstanceActive(id));

    if (inactiveModules.length === 0) {
      setStatus('All three framework modules are already active.');

      return;
    }

    await Promise.all(inactiveModules.map(({ adapterId }) => ensureAdapter(adapterId)));
    const requests: ModuleRequest[] = inactiveModules.map((module) => ({
      moduleId: module.id,
      version: exactVersion(
        module.key === 'react' && currentReactVersion === 2 ? VERSION_2 : VERSION_1,
      ),
    }));
    const plan = createPlan(requests);

    try {
      await runtime.activate(plan, {
        mountTargets: new Map<ModuleId, MountTarget>(
          inactiveModules.map(({ id }) => [id, getMountTarget(id)] as const),
        ),
      });

      for (const module of inactiveModules) {
        setModulePlaceholder(module, false);
      }
    } catch (error) {
      for (const module of inactiveModules) {
        if (!isCurrentInstanceActive(module.id)) {
          setModulePlaceholder(module, true);
        }
      }

      throw error;
    }

    setStatus('All three framework modules are active in one FMR runtime.');
  });
}

async function disposeModule(module: DemoModule): Promise<void> {
  await runOperation(`Disposing ${module.title}…`, async () => {
    const report = await runtime.dispose(module.id);

    if (report.mountReleased) {
      setModulePlaceholder(module, true);
    }

    const failureCount = report.failures.length + report.resources.failures.length;

    setStatus(
      failureCount === 0 && report.moduleDisposed
        ? `${module.title} disposed. Its mount and registered resources were released.`
        : `${module.title} disposal completed with ${failureCount} cleanup failure(s). Inspect runtime events.`,
      failureCount === 0 ? 'ready' : 'failed',
    );
  });
}

async function replaceReact(): Promise<void> {
  await runOperation(`Staging React release v${currentReactVersion === 1 ? 2 : 1}…`, async () => {
    await ensureAdapter('react-dom');
    const nextVersion = currentReactVersion === 1 ? 2 : 1;
    const version = nextVersion === 1 ? VERSION_1 : VERSION_2;
    const plan = createPlan([{ moduleId: REACT_MODULE_ID, version: exactVersion(version) }]);

    await runtime.replace(plan);
    currentReactVersion = nextVersion;
    const generation = runtime
      .inspect(REACT_MODULE_ID)
      .find((item) => item.ownership === 'current')?.generation;

    setStatus(
      `React v${nextVersion} published as generation ${generation ?? '—'}. Vue and Svelte kept their active generations.`,
    );
  });
}

async function shutdown(): Promise<void> {
  await runOperation('Releasing active generations and shutting down…', async () => {
    const reports = await runtime.shutdown();
    const failures = reports.reduce(
      (total, report) => total + report.failures.length + report.resources.failures.length,
      0,
    );

    // Shutdown is terminal for an FMRRuntime. Return the demo to its page-load
    // state by creating a fresh session; never reopen or reuse the shut-down instance.
    unsubscribeDiagnostics?.();
    adapters = new ModuleAdapterRegistry();
    adapterLoads = new Map();
    runtime = createRuntime();
    currentReactVersion = 1;
    currentFilter = 'all';
    eventFilter.value = 'all';

    for (const module of modules) {
      const elements = getModuleElements(module.key);

      elements.placeholder.hidden = false;
      elements.version.textContent = 'inactive';
      elements.version.className = 'badge badge-ghost badge-sm whitespace-nowrap';
    }

    attachDiagnostics();
    setStatus(
      failures === 0
        ? 'Ready to activate'
        : `Ready to activate. Previous shutdown reported ${failures} cleanup failure(s).`,
      failures === 0 ? 'ready' : 'failed',
    );
  });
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
eventFilter.addEventListener('change', () => {
  currentFilter = eventFilter.value;
  renderEvents();
});

for (const module of modules) {
  const elements = getModuleElements(module.key);

  elements.activate.addEventListener('click', async () => {
    await activateModule(module);
  });
  elements.dispose.addEventListener('click', async () => {
    await disposeModule(module);
  });
}

updateControls();
renderEvents();
setStatus('Ready to activate');
