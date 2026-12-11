# FMR golden-path demo

The golden-path demo shows one host coordinating three independently authored frontend modules:

- React 19 catalog
- Vue 3 activity panel
- Svelte 5 insights panel

Each module is emitted as a separate Vite dynamic-import chunk. The host registers the module
manifests, one Vite-backed artifact loader and one adapter for each framework. FMR resolves and
activates the modules through a single runtime.

## Run locally

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

The root command delegates to the demo package. The demo builds its workspace dependencies in
dependency order before starting Vite, so the command also works when run directly from this
directory:

```sh
pnpm dev
```

Open the local URL printed by Vite.

The root `pnpm build` builds the FMR workspace packages before building this demo. The demo package
can also be built directly after the workspace packages have been built:

```sh
pnpm --filter @federated-module-runtime/golden-path-demo build
pnpm --filter @federated-module-runtime/golden-path-demo preview
```

## Walkthrough

1. **Activate all modules** — the host resolves React v1, Vue and Svelte, then activates them into
   their own mount targets.
2. **Replace React with v2** — FMR stages the second React artifact, prepares its mount and
   commits the adapter's atomic handoff. Vue and Svelte retain their active generations.
3. **Restore React v1** — the same replacement path publishes the first release as a new
   generation.
4. **Shutdown** — FMR closes runtime admission and releases the active framework roots and module
   resources. The lifecycle stream displays the runtime events and generation numbers.

The framework adapters receive the same framework runtimes imported by their module applications.
This keeps React/React DOM, Vue and Svelte paired with their respective module code.

## Build and hosting

Vite's `base` is `/` for local development and `/<repository>/` in the Pages deployment workflow.
The emitted HTML, dynamic-import chunks, CSS and asset references therefore work on a GitHub Pages
project site.

The Pages workflow builds the workspace and publishes `examples/vite-demo/dist`. Enable GitHub Pages
with **GitHub Actions** as the deployment source in the repository settings.

The demo's artifact loader maps manifest artifact IDs to Vite-generated dynamic imports. The
sample manifests carry format-valid integrity metadata; a production artifact publishing pipeline
supplies the digest and verifies it according to the host's artifact trust policy before executing
an artifact.

## Architecture

The host composition lives in `src/main.ts`; framework modules live in `src/modules/`. The Svelte
compiler integration in `vite.config.ts` compiles the Svelte 5 component into a browser module. Vite
handles code splitting and rewrites chunk URLs using the configured deployment base.
