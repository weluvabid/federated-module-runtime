# @federated-module-runtime/contracts

Canonical TypeScript contracts shared by the FMR runtime and its integrations.

Loaders implement artifact acquisition through `ModuleLoader`. Framework adapters implement
`ModuleAdapter`, translating native module behavior and optional mount primitives into the
runtime lifecycle contract. Both integrations declare contract version `1`; manifests reference
them by stable integration ID and JSON-only options.
