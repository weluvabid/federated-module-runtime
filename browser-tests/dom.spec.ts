import { expect, test, type Page } from '@playwright/test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface BrowserHarness {
  register(
    artifactId: string,
    root: Element,
    hooks?: {
      readonly initialize?: () => void | Promise<void>;
      readonly prepare?: () => void | Promise<void>;
      readonly dispose?: () => void | Promise<void>;
    },
  ): void;
  activate(artifactId: string, target: Element): Promise<unknown>;
  replace(artifactId: string): Promise<unknown>;
  shutdown(): Promise<readonly { readonly failures: readonly unknown[] }[]>;
  dispose(): Promise<{ readonly failures: readonly unknown[] }>;
  inspect(): readonly { readonly artifactId: string; readonly state: string }[];
}

interface BrowserFixtureGlobal {
  readonly createHarness: (events: string[]) => BrowserHarness;
}

declare global {
  interface Window {
    readonly FMRBrowserFixture: BrowserFixtureGlobal;
  }
}

const fixturePath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../.browser-test/fixture.global.js',
);

async function installFixture(page: Page): Promise<void> {
  await page.goto('about:blank');
  await page.addScriptTag({ path: fixturePath });
}

test('uses native custom-element lifecycle and one mutation for atomic replacement', async ({
  page,
}) => {
  await installFixture(page);

  const result = await page.evaluate(async () => {
    const events: string[] = [];
    const harness = window.FMRBrowserFixture.createHarness(events);

    class FMRProbeElement extends HTMLElement {
      connectedCallback(): void {
        events.push(`connected:${this.dataset['version']}`);
      }

      disconnectedCallback(): void {
        events.push(`disconnected:${this.dataset['version']}`);
      }
    }

    customElements.define('fmr-browser-probe', FMRProbeElement);

    const host = document.createElement('div');
    const hostOwnedChild = document.createElement('p');

    hostOwnedChild.dataset['owner'] = 'host';
    host.append(hostOwnedChild);
    document.body.append(host);

    const firstRoot = document.createElement('fmr-browser-probe');

    firstRoot.dataset['version'] = 'v1';
    const secondRoot = document.createElement('fmr-browser-probe');

    secondRoot.dataset['version'] = 'v2';

    harness.register('v1', firstRoot);
    harness.register('v2', secondRoot);

    await harness.activate('v1', host);
    events.length = 0;

    const mutations: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        mutations.push(`${record.addedNodes.length}:${record.removedNodes.length}`);
      }
    });

    observer.observe(host, { childList: true });
    await harness.replace('v2');
    await new Promise<void>((resolveFrame) => {
      requestAnimationFrame(() => resolveFrame());
    });
    observer.disconnect();

    const children = [...host.children].map((element) => {
      const htmlElement = element as HTMLElement;

      return htmlElement.dataset['version'] ?? htmlElement.dataset['owner'];
    });

    await harness.shutdown();

    return { events, mutations, children };
  });

  expect(result.events).toContain('disconnected:v1');
  expect(result.events).toContain('connected:v2');
  expect(result.mutations).toEqual(['1:1']);
  expect(result.children).toEqual(['host', 'v2']);
});

test('rejects a root created in another document without publishing it', async ({ page }) => {
  await installFixture(page);

  const result = await page.evaluate(async () => {
    const events: string[] = [];
    const harness = window.FMRBrowserFixture.createHarness(events);
    const host = document.createElement('div');
    const iframe = document.createElement('iframe');

    document.body.append(host, iframe);

    const foreignDocument = iframe.contentDocument;

    if (!foreignDocument) {
      throw new Error('iframe document is unavailable');
    }

    const foreignRoot = foreignDocument.createElement('section');

    harness.register('foreign-document-v1', foreignRoot);

    let failure = '';

    try {
      await harness.activate('foreign-document-v1', host);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }

    return {
      failure,
      hostChildren: host.children.length,
      rootIsDetached: foreignRoot.parentNode === null,
      moduleDisposed: events.includes('dispose:foreign-document-v1'),
      retainedInstances: harness.inspect().length,
    };
  });

  expect(result.failure.length).toBeGreaterThan(0);
  expect(result.hostChildren).toBe(0);
  expect(result.rootIsDetached).toBe(true);
  expect(result.moduleDisposed).toBe(true);
  expect(result.retainedInstances).toBe(0);
});

test('mounts into a detached target and follows native connection transitions', async ({
  page,
}) => {
  await installFixture(page);

  const result = await page.evaluate(async () => {
    const events: string[] = [];
    const harness = window.FMRBrowserFixture.createHarness(events);

    class FMRDetachedProbe extends HTMLElement {
      connectedCallback(): void {
        events.push('connected');
      }

      disconnectedCallback(): void {
        events.push('disconnected');
      }
    }

    customElements.define('fmr-detached-probe', FMRDetachedProbe);

    const host = document.createElement('div');
    const root = document.createElement('fmr-detached-probe');

    harness.register('detached-v1', root);
    await harness.activate('detached-v1', host);
    const disconnectedTargetState = {
      targetConnected: host.isConnected,
      rootConnected: root.isConnected,
      parentIsTarget: root.parentNode === host,
    };

    document.body.append(host);
    const connectedRoot = root.isConnected;

    await harness.shutdown();

    return {
      disconnectedTargetState,
      connectedRoot,
      finalRootConnected: root.isConnected,
      events,
    };
  });

  expect(result.disconnectedTargetState).toEqual({
    targetConnected: false,
    rootConnected: false,
    parentIsTarget: true,
  });
  expect(result.connectedRoot).toBe(true);
  expect(result.finalRootConnected).toBe(false);

  const customElementEvents = result.events.filter(
    (event) => event === 'connected' || event === 'disconnected',
  );
  const moduleLifecycleEvents = result.events.filter((event) => event.includes(':'));

  expect(customElementEvents).toEqual(['connected', 'disconnected']);
  expect(moduleLifecycleEvents).toEqual([
    'instantiate:detached-v1',
    'initialize:detached-v1',
    'dispose:detached-v1',
  ]);
});

test('serializes concurrent replacements without interleaving DOM ownership', async ({ page }) => {
  await installFixture(page);

  const result = await page.evaluate(async () => {
    const events: string[] = [];
    const harness = window.FMRBrowserFixture.createHarness(events);
    const host = document.createElement('div');

    document.body.append(host);

    const firstRoot = document.createElement('section');
    const secondRoot = document.createElement('section');
    const thirdRoot = document.createElement('section');

    firstRoot.dataset['version'] = 'v1';
    secondRoot.dataset['version'] = 'v2';
    thirdRoot.dataset['version'] = 'v3';

    let releasePreparation: (() => void) | undefined;
    const preparationGate = new Promise<void>((resolveGate) => {
      releasePreparation = resolveGate;
    });
    let signalPreparationStarted: (() => void) | undefined;
    const preparationStarted = new Promise<void>((resolveStarted) => {
      signalPreparationStarted = resolveStarted;
    });

    harness.register('v1', firstRoot);
    harness.register('v2', secondRoot, {
      prepare: async () => {
        signalPreparationStarted?.();
        await preparationGate;
      },
    });
    harness.register('v3', thirdRoot);

    await harness.activate('v1', host);
    const replaceSecond = harness.replace('v2');

    await preparationStarted;

    const replaceThird = harness.replace('v3');

    await Promise.resolve();
    const thirdInstantiatedBeforeRelease = events.includes('instantiate:v3');

    releasePreparation?.();
    await Promise.all([replaceSecond, replaceThird]);

    const finalChildren = [...host.children].map(
      (element) => (element as HTMLElement).dataset['version'],
    );

    await harness.shutdown();

    return {
      thirdInstantiatedBeforeRelease,
      finalChildren,
      events,
    };
  });

  expect(result.thirdInstantiatedBeforeRelease).toBe(false);
  expect(result.finalChildren).toEqual(['v3']);
  expect(result.events.indexOf('dispose:v1')).toBeLessThan(result.events.indexOf('instantiate:v3'));
});

test('retains ownership when external code moves a root and recovers after restoration', async ({
  page,
}) => {
  await installFixture(page);

  const result = await page.evaluate(async () => {
    const events: string[] = [];
    const harness = window.FMRBrowserFixture.createHarness(events);
    const host = document.createElement('div');
    const foreignHost = document.createElement('aside');

    document.body.append(host, foreignHost);

    const root = document.createElement('section');

    harness.register('owned-v1', root);
    await harness.activate('owned-v1', host);

    foreignHost.append(root);
    const shutdownReport = await harness.shutdown();
    const retainedState = harness.inspect()[0]?.state;
    const disposalBeforeRestore = events.filter((event) => event === 'dispose:owned-v1').length;

    host.append(root);
    const retryReport = await harness.dispose();

    return {
      shutdownFailures: shutdownReport[0]?.failures.length ?? 0,
      retainedState,
      disposalBeforeRestore,
      retryFailures: retryReport.failures.length,
      finalParentIsNull: root.parentNode === null,
      disposalAfterRestore: events.filter((event) => event === 'dispose:owned-v1').length,
    };
  });

  expect(result.shutdownFailures).toBeGreaterThan(0);
  expect(result.retainedState).toBe('failed');
  expect(result.disposalBeforeRestore).toBe(0);
  expect(result.retryFailures).toBe(0);
  expect(result.finalParentIsNull).toBe(true);
  expect(result.disposalAfterRestore).toBe(1);
});
