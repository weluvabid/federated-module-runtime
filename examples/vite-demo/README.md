# FMR golden-path demo

The golden-path demo shows one host coordinating three independently authored frontend modules:

- React 19 catalog
- Vue 3 activity panel
- Svelte 5 insights panel

Each module is emitted as a separate Vite dynamic-import chunk. Framework runtimes and their FMR adapters are loaded on demand when their modules are activated. The host registers manifests and one Vite-backed artifact loader; FMR resolves and activates each module through a single runtime.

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
5. **Inspect observability** — the stacked event cards display the runtime's bounded event history, including operation/phase, sequence, module, generation, outcome, duration, and expandable trace/error metadata.
6. **Shutdown** — FMR closes runtime admission and releases active framework roots and module resources.

## Build and hosting

Vite's `base` is `/` for local development and `/<repository>/` in the Pages deployment workflow. The emitted HTML, dynamic-import chunks, CSS and asset references therefore work on a GitHub Pages project site.

The demo's artifact loader maps manifest artifact IDs to Vite-generated dynamic imports. Sample manifests use format-valid integrity metadata. Production pipelines supply the digest, verified against host trust policy before execution.

## Architecture

The host composition lives in `src/main.ts`; framework modules live in `src/modules/`. The Svelte compiler integration in `vite.config.ts` compiles the Svelte 5 component into a browser module.
