/** JSON-compatible metadata owned by FMR or an integration descriptor. */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | readonly JsonValue[];
export interface JsonObject {
  readonly [key: string]: JsonValue;
}

export type ModuleId = string;
export type AdapterId = string;
export type LoaderId = string;
export type CapabilityId = string;
export type OperationId = string;
export type TraceId = string;
export type SpanId = string;
export type ArtifactId = string;
export type InstanceId = string;
export type RuntimeId = string;
export type Generation = number;

/** A release version. Build metadata is intentionally represented by artifact identity. */
export interface SemanticVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease?: readonly (string | number)[];
}

export interface VersionBound {
  readonly version: SemanticVersion;
  readonly inclusive: boolean;
}

/** An interval-based version constraint; avoids coupling the kernel to a range-string parser. */
export interface VersionRange {
  readonly lower?: VersionBound;
  readonly upper?: VersionBound;
  readonly excluded?: readonly SemanticVersion[];
  readonly includePrerelease?: boolean;
}

export interface ArtifactIdentity {
  readonly id: ArtifactId;
  /** Subresource Integrity-style digest, e.g. `sha256-<base64>`. */
  readonly integrity: string;
}

export interface IntegrationDescriptor {
  readonly id: string;
  /** JSON data interpreted only by the matching integration. */
  readonly options?: JsonObject;
}

export interface ModuleDependency {
  readonly moduleId: ModuleId;
  readonly version: VersionRange;
  readonly optional?: boolean;
}

export interface CapabilityRequirement {
  readonly id: CapabilityId;
  readonly version: VersionRange;
  readonly optional?: boolean;
}

export interface CapabilityDeclaration {
  readonly id: CapabilityId;
  readonly version: SemanticVersion;
}

/** Opaque runtime value. FMR validates its declared identity/version but never interprets it. */
export interface CapabilityBinding extends CapabilityDeclaration {
  readonly value: unknown;
}

export interface CapabilityAccess {
  /** Returns only a capability explicitly resolved and granted to this module. */
  get(id: CapabilityId): CapabilityBinding | undefined;
}

/** Static, JSON-serializable declaration. No executable callbacks belong in a manifest. */
export interface ModuleManifest {
  readonly manifestVersion: 1;
  readonly contractVersion: 1;
  readonly id: ModuleId;
  readonly version: SemanticVersion;
  readonly artifact: ArtifactIdentity;
  readonly loader: IntegrationDescriptor;
  readonly adapter: IntegrationDescriptor;
  readonly dependencies: readonly ModuleDependency[];
  readonly requires?: readonly CapabilityRequirement[];
  readonly provides?: readonly CapabilityDeclaration[];
}

export interface ModuleRequest {
  readonly moduleId: ModuleId;
  readonly version: VersionRange;
}

export type CapabilityProviderSelection =
  | {
      readonly capabilityId: CapabilityId;
      readonly provider: { readonly kind: 'module'; readonly moduleId: ModuleId };
    }
  | {
      readonly capabilityId: CapabilityId;
      readonly provider: { readonly kind: 'host' };
    };

export interface ResolutionPolicy {
  /** Stable policy revision; changing policy invalidates prior plans. */
  readonly revision: string;
  /** Explicitly resolves otherwise ambiguous capability providers. */
  readonly capabilityProviders?: readonly CapabilityProviderSelection[];
  /** Host-provided capability declarations available during planning. */
  readonly hostCapabilities?: readonly CapabilityDeclaration[];
}

export interface RegistrySnapshot {
  readonly id: string;
  readonly manifests: readonly ModuleManifest[];
}

export type ResolvedDependency =
  | { readonly moduleId: ModuleId; readonly kind: 'module' }
  | {
      readonly kind: 'capability';
      readonly capabilityId: CapabilityId;
      readonly provider:
        { readonly kind: 'module'; readonly moduleId: ModuleId } | { readonly kind: 'host' };
    };

export interface ResolvedModule {
  readonly manifest: ModuleManifest;
  /** Direct dependencies, in deterministic planner order. */
  readonly dependencies: readonly ResolvedDependency[];
}

export type ResolutionDecisionKind = 'selected' | 'omitted-optional';
export type ResolutionDecisionReason =
  | 'ROOT_REQUEST'
  | 'MODULE_DEPENDENCY'
  | 'CAPABILITY_PROVIDER'
  | 'HOST_CAPABILITY'
  | 'OPTIONAL_DEPENDENCY_UNAVAILABLE'
  | 'OPTIONAL_DEPENDENCY_INCOMPATIBLE';

export interface ResolutionDecision {
  readonly kind: ResolutionDecisionKind;
  readonly requesterId?: ModuleId;
  readonly moduleId?: ModuleId;
  readonly artifactId?: ArtifactId;
  readonly capabilityId?: CapabilityId;
  readonly reason: ResolutionDecisionReason;
}

/** Immutable output of planning against one immutable registry snapshot. */
export interface ResolvedPlan {
  readonly registrySnapshotId: string;
  readonly policyRevision: string;
  readonly rootModuleIds: readonly ModuleId[];
  /** Deterministic dependency-first topological order. */
  readonly modules: readonly ResolvedModule[];
  readonly decisions: readonly ResolutionDecision[];
}

export interface LoadRequest {
  readonly manifest: ModuleManifest;
  readonly operationId: OperationId;
  readonly generation: Generation;
}

/** Opaque to core. The loader owns interpretation of the acquired artifact. */
export interface LoadedModule {
  readonly manifest: ModuleManifest;
  readonly value: unknown;
}

export interface ResourceCleanupContext {
  readonly moduleId: ModuleId;
  readonly instanceId: InstanceId;
  readonly generation: Generation;
  readonly signal: AbortSignal;
}

export interface ResourceCleanupFailure {
  readonly resourceId: string;
  readonly error: RuntimeError;
}

export interface ResourceDisposalReport {
  readonly attempted: number;
  readonly disposed: number;
  readonly failures: readonly ResourceCleanupFailure[];
}

export interface InstanceDisposalFailure {
  /** `mount-release` also covers aborting an unpublished prepared mount. */
  readonly phase: 'mount-release' | 'module-dispose';
  readonly error: RuntimeError;
}

export interface InstanceDisposalReport {
  /** True only when no prepared token or published mount handle remains owned. */
  readonly mountReleased: boolean;
  readonly moduleDisposed: boolean;
  readonly resources: ResourceDisposalReport;
  readonly failures: readonly InstanceDisposalFailure[];
}

/** Each registered cleanup is attempted once; disposal returns the immutable failure report. */
export interface ResourceScope {
  readonly disposed: boolean;
  add(cleanup: (context: ResourceCleanupContext) => void | Promise<void>): string;
  child(): ResourceScope;
  dispose(context: ResourceCleanupContext): Promise<ResourceDisposalReport>;
}

export interface RuntimeContext {
  readonly moduleId: ModuleId;
  readonly artifact: ArtifactIdentity;
  readonly instanceId: InstanceId;
  readonly generation: Generation;
  /**
   * Aborted when disposal is requested. `dispose()` and adapter cleanup hooks receive a fresh
   * cleanup context with a non-aborted signal so teardown can finish.
   */
  readonly signal: AbortSignal;
  readonly resources: ResourceScope;
  readonly capabilities: CapabilityAccess;
  /** Publish only capabilities declared by this module; valid during initialize only. */
  publishCapability(binding: CapabilityBinding): void;
}

export interface MountTarget {
  /** Stable host-assigned identifier for diagnostics and ownership. */
  readonly id: string;
  /** Opaque host-owned target. Only the selected adapter may interpret `value`. */
  readonly value: unknown;
}

export interface ModuleUpdate {
  readonly value?: JsonValue;
}

/** Normalized instance behavior. FMR controls when each hook is invoked. */
export type ModuleLifecycleState =
  | 'created'
  | 'initializing'
  | 'ready'
  | 'preparing'
  | 'prepared'
  | 'mounting'
  | 'mounted'
  | 'updating'
  | 'failed'
  | 'disposing'
  | 'disposed';

export interface ModuleInstance {
  initialize(context: RuntimeContext): void | Promise<void>;
  /** Optional replacement staging hook; runs before adapter mount preparation and publication. */
  prepare?(context: RuntimeContext): void | Promise<void>;
  update?(update: ModuleUpdate, context: RuntimeContext): void | Promise<void>;
  /**
   * Invoked at most once per generation with a fresh cleanup signal; failed disposal is retained
   * in runtime diagnostics.
   */
  dispose(context: RuntimeContext): void | Promise<void>;
}

/** Opaque adapter-owned token for a staged, not-yet-published mount. */
export interface PreparedMount {
  readonly value: unknown;
}

/** Opaque adapter-owned token for a published mount. */
export interface MountedHandle {
  readonly value: unknown;
}

export interface MountCommitResult {
  readonly active: MountedHandle;
  /** Required and identical to the supplied previous handle on successful replacement. */
  readonly retired?: MountedHandle;
}

export type ModuleAdapterCapabilities =
  | { readonly mount: false; readonly atomicReplacement: false }
  | { readonly mount: true; readonly atomicReplacement: false }
  | { readonly mount: true; readonly atomicReplacement: true };

interface ModuleAdapterBase {
  readonly id: AdapterId;
  readonly contractVersion: 1;
  instantiate(
    loaded: LoadedModule,
    context: RuntimeContext,
  ): ModuleInstance | Promise<ModuleInstance>;
}

/**
 * Framework-specific translation and bounded mount primitives.
 *
 * `prepareMount()` must be side-effect isolated until commit; if it rejects, it must leave no
 * externally published mount behind. For adapters advertising `atomicReplacement`, a successful
 * `commitMount(prepared, previous)` must atomically publish `active` and retire the exact
 * `previous` handle (returned as `retired`). If commit rejects, the previous handle must remain
 * active and the prepared token must remain abortable. FMR relies on these guarantees to preserve
 * the old generation when staging or commit fails.
 */
export type ModuleAdapter =
  | (ModuleAdapterBase & {
      readonly capabilities: { readonly mount: false; readonly atomicReplacement: false };
      readonly prepareMount?: never;
      readonly commitMount?: never;
      readonly abortMount?: never;
      readonly releaseMount?: never;
    })
  | (ModuleAdapterBase & {
      readonly capabilities: { readonly mount: true; readonly atomicReplacement: false };
      prepareMount(
        instance: ModuleInstance,
        target: MountTarget,
        context: RuntimeContext,
      ): PreparedMount | Promise<PreparedMount>;
      commitMount(
        prepared: PreparedMount,
        previous: undefined,
        context: RuntimeContext,
      ): MountCommitResult | Promise<MountCommitResult>;
      /** Must be safe to retry after rejection; FMR retains the prepared token until success. */
      abortMount(prepared: PreparedMount, context: RuntimeContext): void | Promise<void>;
      /** Must be safe to retry after rejection; FMR retains ownership until success. */
      releaseMount(mounted: MountedHandle, context: RuntimeContext): void | Promise<void>;
    })
  | (ModuleAdapterBase & {
      readonly capabilities: { readonly mount: true; readonly atomicReplacement: true };
      prepareMount(
        instance: ModuleInstance,
        target: MountTarget,
        context: RuntimeContext,
      ): PreparedMount | Promise<PreparedMount>;
      /**
       * With `atomicReplacement`, commit is all-or-nothing: rejection leaves `previous` active;
       * success returns that exact handle as `retired`.
       */
      commitMount(
        prepared: PreparedMount,
        previous: MountedHandle | undefined,
        context: RuntimeContext,
      ): MountCommitResult | Promise<MountCommitResult>;
      /** Must be safe to retry after rejection; FMR retains the prepared token until success. */
      abortMount(prepared: PreparedMount, context: RuntimeContext): void | Promise<void>;
      /** Must be safe to retry after rejection; FMR retains ownership until success. */
      releaseMount(mounted: MountedHandle, context: RuntimeContext): void | Promise<void>;
    });

/** Acquisition only. It must not resolve dependencies or orchestrate lifecycle. */
export interface ModuleLoader {
  readonly id: LoaderId;
  readonly contractVersion: 1;
  load(request: LoadRequest, signal: AbortSignal): Promise<LoadedModule>;
}

export type RuntimeErrorCode =
  | 'INVALID_MANIFEST'
  | 'INVALID_VERSION'
  | 'INVALID_VERSION_RANGE'
  | 'REGISTRY_CONFLICT'
  | 'DUPLICATE_MODULE'
  | 'MODULE_NOT_FOUND'
  | 'DEPENDENCY_CYCLE'
  | 'DEPENDENCY_CONFLICT'
  | 'AMBIGUOUS_CAPABILITY_PROVIDER'
  | 'CAPABILITY_UNAVAILABLE'
  | 'INVALID_CAPABILITY_PUBLICATION'
  | 'LOADER_NOT_FOUND'
  | 'ADAPTER_NOT_FOUND'
  | 'INCOMPATIBLE_INTEGRATION'
  | 'INVALID_INTEGRATION'
  | 'LOAD_FAILED'
  | 'INVALID_LOADER_RESULT'
  | 'INTEGRITY_MISMATCH'
  | 'INSTANTIATION_FAILED'
  | 'INVALID_ADAPTER_RESULT'
  | 'INVALID_TRANSITION'
  | 'OPERATION_CANCELLED'
  | 'STALE_GENERATION'
  | 'INITIALIZATION_FAILED'
  | 'PREPARATION_FAILED'
  | 'MOUNT_FAILED'
  | 'MOUNT_UNSUPPORTED'
  | 'UPDATE_FAILED'
  | 'DISPOSAL_FAILED'
  | 'RESOURCE_SCOPE_DISPOSED'
  | 'CLEANUP_TIMEOUT'
  | 'REPLACEMENT_FAILED'
  | 'TIMEOUT'
  | 'RUNTIME_SHUTTING_DOWN'
  | 'INTERNAL_ERROR';

export type RuntimeErrorOrigin =
  'registry' | 'planner' | 'loader' | 'adapter' | 'module' | 'resource' | 'runtime' | 'host';

export interface RuntimeError {
  readonly code: RuntimeErrorCode;
  readonly origin: RuntimeErrorOrigin;
  readonly message: string;
  readonly moduleId?: ModuleId;
  readonly operationId?: OperationId;
  readonly phase?: string;
  readonly cause?: unknown;
  readonly retryable: boolean;
}

export type RuntimeOperationOutcome = 'success' | 'failure' | 'cancelled';

export interface RuntimeEvent {
  /** Monotonic within this runtime instance; timestamps are not an ordering primitive. */
  readonly runtimeId: RuntimeId;
  readonly sequence: number;
  readonly traceId: TraceId;
  readonly spanId: SpanId;
  readonly parentSpanId?: SpanId;
  readonly operationId: OperationId;
  readonly moduleId?: ModuleId;
  readonly artifactId?: ArtifactId;
  readonly generation?: Generation;
  readonly operation: string;
  readonly phase: string;
  readonly outcome: RuntimeOperationOutcome;
  /** Wall-clock epoch milliseconds; never use this field to establish event order. */
  readonly timestamp: number;
  readonly durationMs?: number;
  readonly error?: RuntimeError;
}

export interface RuntimeDecision {
  readonly runtimeId: RuntimeId;
  readonly sequence: number;
  readonly traceId: TraceId;
  readonly operationId: OperationId;
  readonly subject: string;
  readonly outcome: 'selected' | 'rejected' | 'omitted';
  readonly reason: string;
  readonly moduleId?: ModuleId;
  readonly artifactId?: ArtifactId;
  readonly details?: JsonObject;
}

export interface ModuleCleanupSnapshot {
  /** Adapter-owned mount state retained by the runtime. */
  readonly mount: 'none' | 'prepared' | 'published';
  /** Module disposal is deliberately one-shot after invocation. */
  readonly module: 'pending' | 'disposed' | 'failed';
  /** Resource cleanup is deliberately one-shot after invocation. */
  readonly resources: 'pending' | 'disposed' | 'failed';
  /** True only while retry-safe adapter cleanup still owns a token or handle. */
  readonly retryable: boolean;
}

export interface ModuleInstanceSnapshot {
  readonly moduleId: ModuleId;
  readonly artifactId: ArtifactId;
  readonly instanceId: InstanceId;
  readonly generation: Generation;
  readonly state: ModuleLifecycleState;
  /** `current` is the generation currently associated with the module ID; `retired` is retained cleanup. */
  readonly ownership: 'current' | 'retired';
  /** Present after cleanup has started or when the generation has failed. */
  readonly cleanup?: ModuleCleanupSnapshot;
  readonly mountTargetId?: string;
}

export interface RuntimeSnapshot {
  readonly runtimeId: RuntimeId;
  readonly sequence: number;
  readonly capturedAt: number;
  readonly droppedEvents: number;
  readonly droppedDecisions: number;
  readonly instances: readonly ModuleInstanceSnapshot[];
}

export interface RuntimeTrace {
  readonly runtimeId: RuntimeId;
  readonly traceId: TraceId;
  readonly complete: boolean;
  readonly events: readonly RuntimeEvent[];
  readonly decisions: readonly RuntimeDecision[];
}

/** Read-only diagnostics surface. It must never expose runtime mutation methods. */
export interface RuntimeDiagnostics {
  subscribe(listener: (event: RuntimeEvent) => void): () => void;
  subscribeDecisions(listener: (decision: RuntimeDecision) => void): () => void;
  events(): readonly RuntimeEvent[];
  decisions(): readonly RuntimeDecision[];
  snapshot(): RuntimeSnapshot;
  inspect(moduleId: ModuleId): readonly ModuleInstanceSnapshot[];
  getTrace(traceId: TraceId): RuntimeTrace | undefined;
}
