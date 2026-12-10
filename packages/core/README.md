# @federated-module-runtime/core

The FMR coordination kernel. FMR owns the structured contracts and resolution policy; established
libraries provide standard algorithms:

- `semver` handles SemVer precedence and range evaluation behind FMR's structured `VersionRange`.
- `@dagrejs/graphlib` provides dependency-graph cycle detection and topological ordering.

The planner retains FMR-specific single-version selection, capability-provider policy, optional
dependency semantics, deterministic bounded backtracking, and immutable plan generation. The core
also exports manifest normalization, typed runtime errors, and the in-memory module registry.

## Integrations

`ModuleLoaderRegistry` and `ModuleAdapterRegistry` own explicit integration registration and lookup.
An integration ID has one owner at a time; replacement requires unregistering the current instance.
Both registries reject unsupported contract versions and validate the adapter's declared mount hooks.

`resolveIntegrations()` resolves the loader and adapter named by a manifest. `loadModule()` invokes
the selected loader, rejects results whose normalized manifest differs from the selected artifact,
and attributes acquisition/cancellation failures to the loader. `instantiateModule()` validates the
adapter-created lifecycle instance and attributes instantiation failures to the adapter.

Loaders acquire artifacts only. Adapters translate the loaded value into FMR's lifecycle contract.
Neither integration resolves dependencies or owns runtime orchestration.
