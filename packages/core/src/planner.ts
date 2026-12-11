import { Graph, alg } from '@dagrejs/graphlib';
import type {
  CapabilityDeclaration,
  CapabilityRequirement,
  ModuleDependency,
  ModuleId,
  ModuleManifest,
  ModuleRequest,
  RegistrySnapshot,
  ResolutionDecision,
  ResolutionPolicy,
  ResolvedDependency,
  ResolvedModule,
  ResolvedPlan,
  VersionRange,
} from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from './errors.js';
import {
  compareManifestDescending,
  compareText,
  normalizePlannerInput,
  rangeKey,
  type NormalizedInput,
} from './planner-input.js';
import { compareVersions, satisfiesVersionRange, versionToString } from './semver.js';

interface ProviderCandidate {
  readonly kind: 'module' | 'host';
  readonly moduleId?: ModuleId;
  readonly manifest?: ModuleManifest;
  readonly manifests?: readonly ModuleManifest[];
}

interface ResolutionChoice {
  readonly moduleId: ModuleId;
  readonly selectedVersion: string;
  readonly candidates: readonly string[];
}

function plannerError(
  code:
    | 'MODULE_NOT_FOUND'
    | 'DEPENDENCY_CYCLE'
    | 'DEPENDENCY_CONFLICT'
    | 'AMBIGUOUS_CAPABILITY_PROVIDER'
    | 'CAPABILITY_UNAVAILABLE'
    | 'DUPLICATE_MODULE',
  message: string,
  moduleId?: string,
): FMRRuntimeError {
  return new FMRRuntimeError({
    code,
    origin: 'planner',
    message,
    ...(moduleId === undefined ? {} : { moduleId }),
  });
}

function matchesCapability(
  manifest: ModuleManifest,
  requirement: CapabilityRequirement,
): CapabilityDeclaration | undefined {
  return manifest.provides?.find(
    (provided) =>
      provided.id === requirement.id &&
      satisfiesVersionRange(provided.version, requirement.version),
  );
}

function dependencySort(left: ResolvedDependency, right: ResolvedDependency): number {
  if (left.kind !== right.kind) {
    return left.kind === 'module' ? -1 : 1;
  }

  if (left.kind === 'module' && right.kind === 'module') {
    return compareText(left.moduleId, right.moduleId);
  }

  if (left.kind === 'capability' && right.kind === 'capability') {
    return (
      compareText(left.capabilityId, right.capabilityId) ||
      compareText(
        left.provider.kind === 'module' ? left.provider.moduleId : '',
        right.provider.kind === 'module' ? right.provider.moduleId : '',
      )
    );
  }

  return 0;
}

function findCyclePath(graph: Graph, cycleNodes: ReadonlySet<string>): string[] {
  const start = [...cycleNodes].sort(compareText)[0];

  if (start === undefined) {
    return [];
  }

  const path = [start];
  const active = new Set([start]);
  const search = (current: string): boolean => {
    const predecessors = (graph.predecessors(current) ?? [])
      .filter((node: string) => cycleNodes.has(node))
      .sort(compareText);

    for (const next of predecessors) {
      if (next === start) {
        path.push(start);

        return true;
      }

      if (active.has(next)) {
        continue;
      }

      active.add(next);
      path.push(next);

      if (search(next)) {
        return true;
      }

      path.pop();
      active.delete(next);
    }

    return false;
  };

  return search(start) ? path : [];
}

/**
 * Plans a single-version-per-module dependency graph against an immutable registry snapshot.
 * It never loads, executes, or mutates modules. Candidate versions are considered in descending
 * SemVer order, with deterministic backtracking when later constraints invalidate an earlier
 * choice.
 */
function createResolutionPlanAttempt(
  input: NormalizedInput,
  forcedVersions: ReadonlyMap<ModuleId, string>,
  choices: ResolutionChoice[],
): ResolvedPlan {
  const chosen = new Map<ModuleId, ModuleManifest>();
  const graph = new Map<ModuleId, Map<string, ResolvedDependency>>();
  const decisions: ResolutionDecision[] = [];
  const policySelections = new Map(
    (input.policy.capabilityProviders ?? []).map((selection) => [
      selection.capabilityId,
      selection,
    ]),
  );
  const usedPolicySelections = new Set<string>();

  const addDependency = (requesterId: ModuleId, dependency: ResolvedDependency): void => {
    const dependencies = graph.get(requesterId) ?? new Map<string, ResolvedDependency>();
    const key =
      dependency.kind === 'module'
        ? `module:${dependency.moduleId}`
        : `capability:${dependency.capabilityId}:${dependency.provider.kind}:${
            dependency.provider.kind === 'module' ? dependency.provider.moduleId : ''
          }`;

    dependencies.set(key, Object.freeze(dependency));
    graph.set(requesterId, dependencies);
  };

  const resolveModule = (
    moduleId: ModuleId,
    ranges: readonly VersionRange[],
    requesterId: ModuleId | undefined,
    reason: 'ROOT_REQUEST' | 'MODULE_DEPENDENCY' | 'CAPABILITY_PROVIDER',
    capabilityId?: string,
    candidateManifests?: readonly ModuleManifest[],
  ): ModuleManifest => {
    const existing = chosen.get(moduleId);

    if (existing) {
      const matchesProviderCandidates =
        candidateManifests === undefined ||
        candidateManifests.some(
          (candidate) => versionToString(candidate.version) === versionToString(existing.version),
        );

      if (
        !matchesProviderCandidates ||
        !ranges.every((range) => satisfiesVersionRange(existing.version, range))
      ) {
        throw plannerError(
          'DEPENDENCY_CONFLICT',
          `${requesterId ?? 'root'} requires ${moduleId} ${ranges.map(rangeKey).join(' & ')}, ` +
            `but ${versionToString(existing.version)} is already selected`,
          moduleId,
        );
      }

      if (requesterId !== undefined) {
        decisions.push(
          Object.freeze({
            kind: 'selected',
            requesterId,
            moduleId,
            artifactId: existing.artifact.id,
            ...(capabilityId === undefined ? {} : { capabilityId }),
            reason,
          }),
        );
      }

      return existing;
    }

    const versions = input.manifests.get(moduleId) ?? [];

    if (versions.length === 0) {
      throw plannerError(
        'MODULE_NOT_FOUND',
        `module '${moduleId}' is not present in registry snapshot`,
        moduleId,
      );
    }

    const candidates = (candidateManifests ?? versions).filter((candidate) =>
      ranges.every((range) => satisfiesVersionRange(candidate.version, range)),
    );
    const forcedVersion = forcedVersions.get(moduleId);
    const selected =
      forcedVersion === undefined
        ? candidates[0]
        : candidates.find((candidate) => versionToString(candidate.version) === forcedVersion);

    if (selected !== undefined || forcedVersion !== undefined) {
      choices.push({
        moduleId,
        selectedVersion:
          forcedVersion ?? (selected === undefined ? '' : versionToString(selected.version)),
        candidates: candidates.map((candidate) => versionToString(candidate.version)),
      });
    }

    if (!selected) {
      throw plannerError(
        'DEPENDENCY_CONFLICT',
        `no registered version of '${moduleId}' satisfies all constraints: ${ranges
          .map(rangeKey)
          .join(' & ')}`,
        moduleId,
      );
    }

    chosen.set(moduleId, selected);
    graph.set(moduleId, new Map());

    if (requesterId !== undefined || reason === 'ROOT_REQUEST') {
      decisions.push(
        Object.freeze({
          kind: 'selected',
          ...(requesterId === undefined ? {} : { requesterId }),
          moduleId,
          artifactId: selected.artifact.id,
          ...(capabilityId === undefined ? {} : { capabilityId }),
          reason,
        }),
      );
    }

    const dependencies = [...selected.dependencies].sort((left, right) =>
      compareText(left.moduleId, right.moduleId),
    );

    for (const dependency of dependencies) {
      const dependencyManifest = resolveOptionalModuleDependency(selected, dependency);

      if (dependencyManifest) {
        addDependency(selected.id, { kind: 'module', moduleId: dependencyManifest.id });
      }
    }

    const requirements = [...(selected.requires ?? [])].sort((left, right) =>
      compareText(left.id, right.id),
    );

    for (const requirement of requirements) {
      const resolvedProvider = resolveCapability(selected, requirement);

      if (resolvedProvider) {
        addDependency(selected.id, resolvedProvider);
      }
    }

    return selected;
  };

  const resolveOptionalModuleDependency = (
    requester: ModuleManifest,
    dependency: ModuleDependency,
  ): ModuleManifest | undefined => {
    const versions = input.manifests.get(dependency.moduleId) ?? [];

    if (dependency.optional === true && versions.length === 0) {
      decisions.push(
        Object.freeze({
          kind: 'omitted-optional',
          requesterId: requester.id,
          moduleId: dependency.moduleId,
          reason: 'OPTIONAL_DEPENDENCY_UNAVAILABLE',
        }),
      );

      return undefined;
    }

    const selected = chosen.get(dependency.moduleId);

    if (
      dependency.optional === true &&
      selected &&
      !satisfiesVersionRange(selected.version, dependency.version)
    ) {
      decisions.push(
        Object.freeze({
          kind: 'omitted-optional',
          requesterId: requester.id,
          moduleId: dependency.moduleId,
          artifactId: selected.artifact.id,
          reason: 'OPTIONAL_DEPENDENCY_INCOMPATIBLE',
        }),
      );

      return undefined;
    }

    if (
      dependency.optional === true &&
      !selected &&
      !versions.some((candidate) => satisfiesVersionRange(candidate.version, dependency.version))
    ) {
      decisions.push(
        Object.freeze({
          kind: 'omitted-optional',
          requesterId: requester.id,
          moduleId: dependency.moduleId,
          reason: 'OPTIONAL_DEPENDENCY_INCOMPATIBLE',
        }),
      );

      return undefined;
    }

    return resolveModule(
      dependency.moduleId,
      [dependency.version],
      requester.id,
      'MODULE_DEPENDENCY',
    );
  };

  const resolveCapability = (
    requester: ModuleManifest,
    requirement: CapabilityRequirement,
  ): ResolvedDependency | undefined => {
    const hostCandidates = (input.policy.hostCapabilities ?? [])
      .filter(
        (candidate) =>
          candidate.id === requirement.id &&
          satisfiesVersionRange(candidate.version, requirement.version),
      )
      .sort((left, right) => compareVersions(right.version, left.version));

    const selectedProvider = policySelections.get(requirement.id);

    if (selectedProvider !== undefined) {
      usedPolicySelections.add(requirement.id);
    }

    const moduleCandidates = new Map<ModuleId, ModuleManifest[]>();

    for (const [moduleId, versions] of input.manifests) {
      if (moduleId === requester.id) {
        continue;
      }

      const alreadyChosen = chosen.get(moduleId);
      const candidates = (alreadyChosen ? [alreadyChosen] : versions).filter(
        (manifest) => matchesCapability(manifest, requirement) !== undefined,
      );

      if (candidates.length > 0) {
        moduleCandidates.set(moduleId, candidates.sort(compareManifestDescending));
      }
    }

    let candidates: ProviderCandidate[] = [];

    if (selectedProvider) {
      if (selectedProvider.provider.kind === 'host') {
        const host = hostCandidates[0];

        candidates = host === undefined ? [] : [{ kind: 'host' }];
      } else {
        const manifests = moduleCandidates.get(selectedProvider.provider.moduleId) ?? [];
        const manifest = manifests[0];

        candidates =
          manifest === undefined
            ? []
            : [
                {
                  kind: 'module',
                  moduleId: selectedProvider.provider.moduleId,
                  manifest,
                  manifests,
                },
              ];
      }
    } else {
      const host = hostCandidates[0];

      if (host !== undefined) {
        candidates.push({ kind: 'host' });
      }

      for (const [moduleId, manifests] of moduleCandidates) {
        const manifest = manifests[0];

        if (manifest !== undefined) {
          candidates.push({ kind: 'module', moduleId, manifest, manifests });
        }
      }
    }

    if (candidates.length === 0) {
      if (requirement.optional === true) {
        const providerDeclared =
          (input.policy.hostCapabilities ?? []).some(
            (candidate) => candidate.id === requirement.id,
          ) ||
          [...input.manifests.values()].some((versions) =>
            versions.some((manifest) =>
              manifest.provides?.some((provided) => provided.id === requirement.id),
            ),
          );

        decisions.push(
          Object.freeze({
            kind: 'omitted-optional',
            requesterId: requester.id,
            reason: providerDeclared
              ? 'OPTIONAL_DEPENDENCY_INCOMPATIBLE'
              : 'OPTIONAL_DEPENDENCY_UNAVAILABLE',
          }),
        );

        return undefined;
      }

      throw plannerError(
        'CAPABILITY_UNAVAILABLE',
        `required capability '${requirement.id}' is unavailable`,
        requester.id,
      );
    }

    if (candidates.length > 1) {
      throw plannerError(
        'AMBIGUOUS_CAPABILITY_PROVIDER',
        `capability '${requirement.id}' has multiple providers; select one in resolution policy`,
        requester.id,
      );
    }

    const provider = candidates[0];

    if (provider === undefined) {
      throw plannerError(
        'CAPABILITY_UNAVAILABLE',
        `capability '${requirement.id}' has no selected provider`,
        requester.id,
      );
    }

    if (provider.kind === 'host') {
      decisions.push(
        Object.freeze({
          kind: 'selected',
          requesterId: requester.id,
          capabilityId: requirement.id,
          reason: 'HOST_CAPABILITY',
          details: Object.freeze({ capabilityId: requirement.id, provider: 'host' }),
        }),
      );

      return Object.freeze({
        kind: 'capability',
        capabilityId: requirement.id,
        provider: Object.freeze({ kind: 'host' }),
      });
    }

    if (!provider.moduleId || !provider.manifest) {
      throw plannerError(
        'CAPABILITY_UNAVAILABLE',
        `capability '${requirement.id}' has an invalid provider`,
        requester.id,
      );
    }

    const moduleManifest = resolveModule(
      provider.moduleId,
      [],
      requester.id,
      'CAPABILITY_PROVIDER',
      requirement.id,
      provider.manifests ?? [provider.manifest],
    );

    return Object.freeze({
      kind: 'capability',
      capabilityId: requirement.id,
      provider: Object.freeze({ kind: 'module', moduleId: moduleManifest.id }),
    });
  };

  const rootConstraints = new Map<ModuleId, VersionRange[]>();

  for (const request of input.requests) {
    const constraints = rootConstraints.get(request.moduleId) ?? [];

    constraints.push(request.version);
    rootConstraints.set(request.moduleId, constraints);
  }

  for (const [moduleId, ranges] of [...rootConstraints].sort(([left], [right]) =>
    compareText(left, right),
  )) {
    resolveModule(
      moduleId,
      [...ranges].sort((left, right) => compareText(rangeKey(left), rangeKey(right))),
      undefined,
      'ROOT_REQUEST',
    );
  }

  for (const capabilityId of policySelections.keys()) {
    if (!usedPolicySelections.has(capabilityId)) {
      throw plannerError(
        'DEPENDENCY_CONFLICT',
        `resolution policy selects a provider for unused capability '${capabilityId}'`,
      );
    }
  }

  const dependencyGraph = new Graph({ directed: true, multigraph: false });

  for (const moduleId of [...chosen.keys()].sort(compareText)) {
    dependencyGraph.setNode(moduleId);
  }

  const edges: Array<readonly [ModuleId, ModuleId]> = [];

  for (const [requesterId, dependencies] of graph) {
    for (const dependency of dependencies.values()) {
      const providerId =
        dependency.kind === 'module'
          ? dependency.moduleId
          : dependency.provider.kind === 'module'
            ? dependency.provider.moduleId
            : undefined;

      if (providerId !== undefined) {
        edges.push([providerId, requesterId]);
      }
    }
  }

  edges.sort(
    ([leftFrom, leftTo], [rightFrom, rightTo]) =>
      compareText(leftFrom, rightFrom) || compareText(leftTo, rightTo),
  );

  for (const [providerId, requesterId] of edges) {
    dependencyGraph.setEdge(providerId, requesterId);
  }

  const cycles = alg.findCycles(dependencyGraph);

  if (cycles.length > 0) {
    const cycle = findCyclePath(dependencyGraph, new Set(cycles[0] ?? []));
    const cycleText =
      cycle.length > 0 ? cycle.join(' -> ') : [...(cycles[0] ?? [])].sort(compareText).join(' -> ');

    throw plannerError(
      'DEPENDENCY_CYCLE',
      `dependency cycle detected: ${cycleText}`,
      cycle[0] ?? cycles[0]?.[0],
    );
  }

  // Stable node and edge insertion makes Graphlib's topological traversal deterministic.
  const orderedIds = alg.topsort(dependencyGraph) as ModuleId[];
  const ordered: ResolvedModule[] = orderedIds.flatMap((moduleId) => {
    const manifest = chosen.get(moduleId);

    if (!manifest) {
      return [];
    }

    return [
      Object.freeze({
        manifest,
        dependencies: Object.freeze(
          [...(graph.get(moduleId)?.values() ?? [])].sort(dependencySort),
        ),
      }),
    ];
  });

  return Object.freeze({
    registrySnapshotId: input.snapshotId,
    policyRevision: input.policy.revision,
    rootModuleIds: Object.freeze(
      [...new Set(input.requests.map((request) => request.moduleId))].sort(compareText),
    ),
    modules: Object.freeze(ordered),
    decisions: Object.freeze(decisions),
  });
}

const MAX_RESOLUTION_ATTEMPTS = 4096;

/**
 * Resolves a single-version dependency graph using deterministic, bounded backtracking.
 * Candidate versions are considered in descending SemVer order. FMR owns the policy;
 * SemVer and graph algorithms are delegated to their established libraries.
 */
export function createResolutionPlan(
  snapshot: RegistrySnapshot,
  requests: readonly ModuleRequest[],
  policy: ResolutionPolicy,
): ResolvedPlan {
  const input = normalizePlannerInput(snapshot, requests, policy);
  let forcedVersions = new Map<ModuleId, string>();
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_RESOLUTION_ATTEMPTS; attempt += 1) {
    const choices: ResolutionChoice[] = [];

    try {
      return createResolutionPlanAttempt(input, forcedVersions, choices);
    } catch (error) {
      lastError = error;
      let advanced = false;

      for (let index = choices.length - 1; index >= 0; index -= 1) {
        const choice = choices[index];

        if (!choice) {
          continue;
        }

        const currentIndex = choice.candidates.indexOf(choice.selectedVersion);
        const nextIndex = currentIndex + 1;

        if (nextIndex >= choice.candidates.length) {
          continue;
        }

        const prefix = new Set(choices.slice(0, index).map((entry) => entry.moduleId));

        forcedVersions = new Map([...forcedVersions].filter(([moduleId]) => prefix.has(moduleId)));
        const nextVersion = choice.candidates[nextIndex];

        if (nextVersion === undefined) {
          continue;
        }

        forcedVersions.set(choice.moduleId, nextVersion);
        advanced = true;
        break;
      }

      if (!advanced) {
        throw error;
      }
    }
  }

  throw plannerError(
    'DEPENDENCY_CONFLICT',
    `dependency resolution exceeded the deterministic search limit of ${MAX_RESOLUTION_ATTEMPTS} ` +
      'attempts',
    lastError instanceof FMRRuntimeError ? lastError.moduleId : undefined,
  );
}
