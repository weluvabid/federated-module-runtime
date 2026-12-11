# FMR golden-path demo

The golden-path demo shows one host coordinating three independently authored frontend modules:

- React 19 catalog
- Vue 3 activity panel
- Svelte 5 insights panel

Each module is emitted as a separate Vite dynamic-import chunk. Framework runtimes and their FMR adapters are also loaded on demand: the React runtime/adapter is not part of the initial host import graph until React is activated, and likewise for Vue and Svelte. The host registers manifests and one Vite-backed artifact loader; FMR resolves and activates each module through a single runtime.

## Run locally

After applying the demo dependency changes, refresh the workspace lockfile once, then install and run from the repository root:

```sh
pnpm install --lockfile-only
pnpm install --frozen-lockfile
pnpm dev
```

The root command delegates to the demo package. The demo builds its workspace dependencies in dependency order before starting Vite, so the command also works when run directly from this directory:

```sh
pnpm dev
```

Open the local URL printed by Vite.

## Walkthrough

1. **Activate all modules** — the host loads the three framework adapters, resolves React v1, Vue and Svelte, then activates them into their own mount targets.
2. **Activate independently** — use an individual module's Activate action to load only that framework and activate only that module.
3. **Dispose independently** — dispose one module without shutting down the other active modules, then activate it again to create a new generation.
4. **Replace React with v2** — FMR stages the second React artifact, prepares its mount and commits the adapter's atomic handoff. Vue and Svelte retain their active generations. Restore React v1 through the same replacement path.
5. **Inspect observability** — the stacked event cards display the runtime's bounded event history, including operation/phase, sequence, module, generation, outcome, duration and expandable trace/error metadata. Filters are views over the runtime diagnostics collection, not a separate event source.
6. **Shutdown** — FMR closes runtime admission and releases active framework roots and module resources. The event cards retain the lifecycle events emitted during shutdown.

The framework adapters receive the same framework runtimes imported by their module applications. The demo uses the ArrayForge browser benchmark's Tailwind CSS 4 + DaisyUI integration and light visual theme. DaisyUI supplies the card, button, badge and select components; runtime events are rendered as full-width stacked cards using the same visual system. The production build inlines the emitted CSS into the HTML entry while preserving JavaScript module chunks for on-demand loading.

## Build and hosting

Vite's `base` is `/` for local development and `/<repository>/` in the Pages deployment workflow. The emitted HTML, dynamic-import chunks, CSS and asset references therefore work on a GitHub Pages project site.

The Pages workflow builds the workspace and publishes `examples/vite-demo/dist`. Enable GitHub Pages with **GitHub Actions** as the deployment source in the repository settings.

The demo's artifact loader maps manifest artifact IDs to Vite-generated dynamic imports. The sample manifests carry format-valid integrity metadata; a production artifact publishing pipeline supplies the digest and verifies it according to the host's artifact trust policy before executing an artifact.

## Architecture

The host composition lives in `src/main.ts`; framework modules live in `src/modules/`. The Svelte compiler integration in `vite.config.ts` compiles the Svelte 5 component into a browser module. Vite handles code splitting and rewrites chunk URLs using the configured deployment base.
