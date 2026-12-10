# @federated-module-runtime/core

The FMR coordination kernel. FMR owns the structured contracts and resolution policy; established
libraries provide standard algorithms:

- `semver` handles SemVer precedence and range evaluation behind FMR's structured `VersionRange`.
- `@dagrejs/graphlib` provides dependency-graph cycle detection and topological ordering.
- `async-mutex` provides per-module asynchronous exclusion; FMR owns keyed lock lifecycle and
  cancellation ordering without reimplementing mutex primitives.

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

## Runtime lifecycle

`FMRRuntime` activates an immutable `ResolvedPlan` in dependency-first order. It serializes operations
per module with `async-mutex`, validates dependency availability, pins active providers while
dependents use them, and exposes explicit `mount`, `update`, `dispose`, and `disposeAll` operations.
A different artifact cannot replace an active module through `activate`; `replace()` stages a new
generation, initializes and prepares it, then publishes it at a single ownership handoff. Mounted
replacement requires the same adapter instance to advertise `atomicReplacement`; adapters must
leave the previous mount untouched when preparation or commit fails and return the exact retired
handle after a successful commit. The previous generation is disposed only after the handoff.
A module with active dependents cannot be replaced because those dependents retain its generation.
A further replacement is blocked until prior retired generations are collected. Failed adapter
retirement is retained and can be retried with `retryRetired()`; module disposal and resource cleanup
remain one-shot. Retirement failure never rolls back the new active generation.

Each activation receives a monotonically increasing per-module generation and an `AbortSignal`.
Disposal aborts in-flight work before waiting for the module's serialized lifecycle slot. A fresh,
non-aborted cleanup signal is supplied to module disposal, mount release and resource cleanup so
teardown can finish after the module lifetime signal has been aborted. A successful adapter
instantiation that races with cancellation is retained long enough for FMR to call its `dispose()`
hook rather than dropping an owned instance.

`ModuleResourceScope` provides child scopes and reverse-registration-order cleanup. Disposal is
idempotent, attempts every cleanup, and reports failures without short-circuiting later cleanup.
A failed prepared-mount abort or published-mount release retains its token/handle and failed
instance record so adapter cleanup can be retried; these adapter cleanup errors are marked
`retryable`. Module disposal and resource cleanup are one-shot because FMR cannot know whether a
rejected hook partially applied its side effects. Runtime snapshots and `inspect()` include retained
retired generations, tagged with `ownership: 'retired'`, and expose their cleanup state so hosts can
see outstanding mount ownership and whether adapter cleanup remains retryable. Current generations
are tagged `ownership: 'current'` and appear first for a module.

`runtime.diagnostics` exposes bounded event/decision/trace retention, immutable snapshots,
per-module inspection, and separate event and decision subscriptions. Listener exceptions are
isolated from lifecycle execution. The sequence is the ordering primitive; wall-clock timestamps
are descriptive only. Optional telemetry integrations can consume these read-only streams without
entering the coordination kernel.

Lifecycle hooks receive the instance lifetime signal through `RuntimeContext.signal`. Loaders also
receive it directly. Integrations and module hooks must observe abort and settle promptly; FMR cannot
forcibly interrupt arbitrary JavaScript that ignores cancellation.

Diagnostics consumers can subscribe to new events and decisions, read bounded recent windows with
`runtime.diagnostics.events()` and `runtime.diagnostics.decisions()`, inspect current module
snapshots, and retrieve retained traces.
`RuntimeSnapshot.sequence` and each event/decision sequence provide ordering; timestamps are not
used for ordering.

`disposeAll()` is best-effort and non-terminal: it walks instances in reverse activation order, but
the runtime remains open for later activation. A dependent that fails to dispose keeps its provider
pinned; the report for that provider records the blocked disposal while unrelated modules are still
processed.

`shutdown()` is the terminal counterpart. It synchronously closes operation admission, aborts active
module and replacement signals, waits for all already-admitted lifecycle operations to settle, and
then performs best-effort disposal of current and retired generations. Concurrent and repeated calls
share one promise and immutable report. Read-only diagnostics remain available afterwards; activation,
replacement, mounting and updates reject with `RUNTIME_SHUTTING_DOWN`. Explicit cleanup operations
(`dispose`, `disposeAll` and `retryRetired`) remain available after shutdown so hosts can retry
retry-safe adapter cleanup; one-shot module/resource hooks are never repeated. Failed cleanup
ownership remains inspectable until collected. Hooks must observe cancellation and settle: arbitrary
JavaScript promises cannot be forcibly interrupted, so shutdown waits rather than discarding resources
still owned by running work. Do not await `shutdown()` from inside a module lifecycle hook because
shutdown waits for that hook to settle.
