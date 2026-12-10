# Federated Module Runtime

**FMR** is a framework- and delivery-agnostic governance and coordination runtime for independently developed frontend modules.

The kernel owns module coordination and lifecycle semantics. External loaders and framework adapters translate their native behavior into FMR contracts; the kernel does not depend on those ecosystems.

## Development

Requirements: Node.js 22 or newer and pnpm 12.27.0.

```sh
pnpm install
pnpm check
pnpm build
```

Install the repository's local Git hooks with:

```sh
pnpm hooks:install
```

## Packages

- `@federated-module-runtime/contracts` — canonical integration and runtime contracts.
- `@federated-module-runtime/core` — the coordination kernel.
- `@federated-module-runtime/opentelemetry` — optional OpenTelemetry API bridge for runtime events and decisions.
- `@federated-module-runtime/dom` — optional framework-neutral browser DOM adapter with atomic root-element replacement.
- `@federated-module-runtime/esm-loader` — optional native ECMAScript module acquisition integration.
