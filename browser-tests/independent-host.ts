import type {
  ModuleAdapter,
  ModuleLoader,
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

interface IndependentArtifact {
  readonly adapter: ModuleAdapter;
  readonly namespace: unknown;
  readonly frameworkVersion: string;
}

declare global {
  interface Window {
    fmrIndependentVersions?: {
      react18: string;
      react19: string;
      svelte50: string;
      svelte560: string;
      vue34: string;
      vue35: string;
      ember: string;
    };
  }
}

const APPLICATIONS = [
  {
    id: 'app.react18',
    artifactId: 'independent-react18',
    adapterId: 'react-dom-18',
    targetId: 'react18-target',
    selector: '#react18-slot',
    path: '/.browser-test/independent/react18.js',
  },
  {
    id: 'app.react19',
    artifactId: 'independent-react19',
    adapterId: 'react-dom-19',
    targetId: 'react19-target',
    selector: '#react19-slot',
    path: '/.browser-test/independent/react19.js',
  },
  {
    id: 'app.svelte50',
    artifactId: 'independent-svelte50',
    adapterId: 'svelte-dom-50',
    targetId: 'svelte50-target',
    selector: '#svelte50-slot',
    path: '/.browser-test/independent/svelte50.js',
  },
  {
    id: 'app.svelte560',
    artifactId: 'independent-svelte560',
    adapterId: 'svelte-dom-560',
    targetId: 'svelte560-target',
    selector: '#svelte560-slot',
    path: '/.browser-test/independent/svelte5.js',
  },
  {
    id: 'app.vue34',
    artifactId: 'independent-vue34',
    adapterId: 'vue-dom-34',
    targetId: 'vue34-target',
    selector: '#vue34-slot',
    path: '/.browser-test/independent/vue34.js',
  },
  {
    id: 'app.vue35',
    artifactId: 'independent-vue35',
    adapterId: 'vue-dom-35',
    targetId: 'vue35-target',
    selector: '#vue35-slot',
    path: '/.browser-test/independent/vue35.js',
  },
  {
    id: 'app.ember',
    artifactId: 'independent-ember',
    adapterId: 'ember-dom-cocktail',
    targetId: 'ember-target',
    selector: '#ember-slot',
    path: '/.browser-test/independent/ember.js',
  },
] as const;

const INTEGRITY = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const VERSION: SemanticVersion = { major: 1, minor: 0, patch: 0 };

function requireElement<T extends Element>(document: Document, selector: string): T {
  const element = document.querySelector<T>(selector);

  if (!element) {
    throw new Error(`Independent ownership fixture is missing required element '${selector}'`);
  }

  return element;
}

function manifest(application: (typeof APPLICATIONS)[number]): ModuleManifest {
  return {
    manifestVersion: 1,
    contractVersion: 1,
    id: application.id,
    version: VERSION,
    artifact: { id: application.artifactId, integrity: INTEGRITY },
    loader: { id: 'independent-app-loader' },
    adapter: { id: application.adapterId },
    dependencies: [],
  };
}

function exactVersion(version: SemanticVersion) {
  return {
    lower: { version, inclusive: true },
    upper: { version, inclusive: true },
  };
}

async function loadArtifact(path: string): Promise<IndependentArtifact> {
  const url = new URL(path, window.location.origin).href;

  return (await import(url)) as IndependentArtifact;
}

export async function start(document: Document = window.document): Promise<void> {
  const status = requireElement<HTMLElement>(document, '#runtime-status');
  const activateButton = requireElement<HTMLButtonElement>(document, '#activate');
  const shutdownButton = requireElement<HTMLButtonElement>(document, '#shutdown');

  const loadedArtifacts = await Promise.all(
    APPLICATIONS.map((application) => loadArtifact(application.path)),
  );
  const [react18, react19, svelte50, svelte560, vue34, vue35, ember] = loadedArtifacts;

  if (!react18 || !react19 || !svelte50 || !svelte560 || !vue34 || !vue35 || !ember) {
    throw new Error('Independent application fixture failed to load all framework artifacts');
  }

  const artifacts = new Map<string, IndependentArtifact>([
    ['independent-react18', react18],
    ['independent-react19', react19],
    ['independent-svelte50', svelte50],
    ['independent-svelte560', svelte560],
    ['independent-vue34', vue34],
    ['independent-vue35', vue35],
    ['independent-ember', ember],
  ]);

  window.fmrIndependentVersions = {
    react18: react18.frameworkVersion,
    react19: react19.frameworkVersion,
    svelte50: svelte50.frameworkVersion,
    svelte560: svelte560.frameworkVersion,
    vue34: vue34.frameworkVersion,
    vue35: vue35.frameworkVersion,
    ember: ember.frameworkVersion,
  };

  const registry = new ModuleRegistry({ id: 'independent-ownership-browser' });

  registry.registerMany(APPLICATIONS.map(manifest));

  const loaders = new ModuleLoaderRegistry();
  const loader: ModuleLoader = {
    id: 'independent-app-loader',
    contractVersion: 1,
    async load(request) {
      const artifact = artifacts.get(request.manifest.artifact.id);

      if (!artifact) {
        throw new Error(
          `Unknown independent application artifact '${request.manifest.artifact.id}'`,
        );
      }

      return { manifest: request.manifest, value: artifact.namespace };
    },
  };

  loaders.register(loader);

  const adapters = new ModuleAdapterRegistry();

  adapters.register(react18.adapter);
  adapters.register(react19.adapter);
  adapters.register(svelte50.adapter);
  adapters.register(svelte560.adapter);
  adapters.register(vue34.adapter);
  adapters.register(vue35.adapter);
  adapters.register(ember.adapter);

  const runtime = new FMRRuntime({
    runtimeId: 'independent-ownership-browser',
    loaders,
    adapters,
  });

  const requests: ModuleRequest[] = APPLICATIONS.map((application) => ({
    moduleId: application.id,
    version: exactVersion(VERSION),
  }));
  const plan: ResolvedPlan = createResolutionPlan(registry.snapshot(), requests, {
    revision: 'independent-application-ownership-v1',
  });
  const mountTargets = new Map(
    APPLICATIONS.map(
      (application) =>
        [
          application.id,
          {
            id: application.targetId,
            value: requireElement<HTMLElement>(document, application.selector),
          },
        ] as const,
    ),
  );

  let activating = false;
  let active = false;
  let shuttingDown = false;
  let shutDown = false;

  activateButton.addEventListener('click', () => {
    if (activating || active || shutDown) {
      return;
    }

    activating = true;
    activateButton.disabled = true;

    void runtime
      .activate(plan, { mountTargets })
      .then(() => {
        activating = false;
        active = true;
        shutdownButton.disabled = false;
        status.textContent = 'Seven independently bundled applications active in one FMR runtime';
      })
      .catch((error: unknown) => {
        activating = false;
        activateButton.disabled = false;
        status.textContent =
          error instanceof Error ? error.message : 'Independent application activation failed';
      });
  });

  shutdownButton.addEventListener('click', () => {
    if (!active || shuttingDown || shutDown) {
      return;
    }

    shuttingDown = true;
    shutdownButton.disabled = true;

    void runtime
      .shutdown()
      .then((reports) => {
        const failures = reports.reduce((total, report) => total + report.failures.length, 0);

        shuttingDown = false;
        shutDown = true;
        status.textContent =
          failures === 0
            ? 'All independently owned applications shut down'
            : `Shutdown completed with ${failures} cleanup failure(s)`;
      })
      .catch((error: unknown) => {
        shuttingDown = false;
        shutdownButton.disabled = false;
        status.textContent =
          error instanceof Error ? error.message : 'Independent application shutdown failed';
      });
  });

  activateButton.disabled = false;
  status.textContent = 'Independent application artifacts loaded';
}

void start().catch((error: unknown) => {
  const status = document.querySelector<HTMLElement>('#runtime-status');

  if (status) {
    status.textContent =
      error instanceof Error ? error.message : 'Independent ownership fixture failed to load';
  }
});
