# @federated-module-runtime/core

The FMR coordination kernel. FMR owns the structured contracts and resolution policy; established
libraries provide standard algorithms:

- `semver` handles SemVer precedence and range evaluation behind FMR's structured `VersionRange`.
- `@dagrejs/graphlib` provides dependency-graph cycle detection and topological ordering.

The planner retains FMR-specific single-version selection, capability-provider policy, optional
dependency semantics, deterministic bounded backtracking, and immutable plan generation. The core
also exports manifest normalization, typed runtime errors, and the in-memory module registry.
