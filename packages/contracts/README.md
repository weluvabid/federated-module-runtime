# @federated-module-runtime/contracts

The canonical TypeScript contracts shared by FMR core and its integrations.

The contracts package defines the data model and lifecycle interfaces used across independently
built modules and host applications.

## Contract groups

| Group                 | Main types                                                                                | Purpose                                          |
| --------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Module identity       | `ModuleManifest`, `ArtifactIdentity`, `SemanticVersion`                                   | Identify a module release and its artifact       |
| Dependencies          | `ModuleDependency`, `VersionRange`, `ModuleRequest`                                       | Declare compatible module versions               |
| Capabilities          | `CapabilityDeclaration`, `CapabilityRequirement`, `CapabilityBinding`, `CapabilityAccess` | Describe and grant module capabilities           |
| Planning              | `ResolutionPolicy`, `ResolvedPlan`, `ResolvedModule`, `ResolutionDecision`                | Represent the planner input and immutable result |
| Acquisition           | `ModuleLoader`, `LoadRequest`, `LoadedModule`                                             | Acquire a module artifact                        |
| Lifecycle             | `ModuleInstance`, `RuntimeContext`, `ModuleLifecycleState`                                | Define module behavior and runtime context       |
| Framework integration | `ModuleAdapter`, `PreparedMount`, `MountedHandle`, `MountCommitResult`                    | Define adapter instantiation and mount ownership |
| Cleanup               | `ResourceScope`, `ResourceDisposalReport`, `InstanceDisposalReport`                       | Track module and mount cleanup                   |
| Diagnostics           | `RuntimeEvent`, `RuntimeDecision`, `RuntimeSnapshot`, `RuntimeTrace`                      | Expose runtime activity and inspection data      |

## Module manifest

A manifest is JSON-compatible metadata. It selects one loader and one adapter by integration ID and
supplies their JSON options.

```ts
import type { ModuleManifest } from '@federated-module-runtime/contracts';

const manifest: ModuleManifest = {
  manifestVersion: 1,
  contractVersion: 1,
  id: 'commerce.catalog',
  version: { major: 1, minor: 2, patch: 0 },
  artifact: {
    id: 'catalog-1.2.0',
    integrity: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  },
  loader: { id: 'native-esm', options: { specifier: 'https://cdn.example.test/catalog/1.2.0.js' } },
  adapter: { id: 'browser-dom' },
  dependencies: [],
  provides: [{ id: 'commerce.catalog-api', version: { major: 1, minor: 0, patch: 0 } }],
};
```

`dependencies` and `requires` use structured version ranges. `provides` declares capability IDs and
release versions. The module publishes the corresponding runtime value during `initialize()`. The
example digest shows the required format; production manifests use the digest generated for the
published artifact.

## Loader contract

A loader receives the selected manifest, operation ID, generation and cancellation signal. It
returns a `LoadedModule` containing the normalized manifest and an opaque namespace value. The
selected adapter interprets that value.

## Adapter contract

An adapter instantiates the loaded namespace into a `ModuleInstance` and declares its mount
capabilities:

- `mount: false` — lifecycle integration without a mount target. - `mount: true, atomicReplacement:
false` — mount and release support. - `mount: true, atomicReplacement: true` — mount support with
  an atomic handoff between generations.

Mounting adapters implement `prepareMount`, `commitMount`, `abortMount` and `releaseMount`. Prepared
tokens and mounted handles are opaque to core and remain owned by their adapter.

## Runtime context

`RuntimeContext` carries module ID, artifact identity, instance ID, generation, cancellation signal,
resource scope and resolved capability access. `publishCapability()` is available during module
initialization for values declared in the manifest.

## Versioning

Loader and adapter descriptors declare contract version `1`. Manifests declare `manifestVersion: 1`
and `contractVersion: 1`. Integration-specific configuration remains JSON data so manifests can be
stored, reviewed and resolved independently of executable integration code.
