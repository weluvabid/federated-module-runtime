import type {
  CapabilityDeclaration,
  CapabilityRequirement,
  ModuleDependency,
  ModuleId,
  ModuleManifest,
  ResolutionDecision,
  ResolvedDependency,
  VersionRange,
} from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from './errors.js';
import {
  compareManifestDescending,
  compareText,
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

export interface ResolutionChoice {
  readonly moduleId: ModuleId;
  readonly selectedVersion: string;
  readonly candidates: readonly string[];
}

export function plannerError(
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

export interface ResolutionAttemptResult {
  readonly chosen: Map<ModuleId, ModuleManifest>;
  readonly graph: Map<ModuleId, Map<string, ResolvedDependency>>;
  readonly decisions: ResolutionDecision[];
}

export function createResolutionPlanAttempt(
  input: NormalizedInput,
  forcedVersions: ReadonlyMap<ModuleId, string>,
  choices: ResolutionChoice[],
): ResolutionAttemptResult {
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

  return { chosen, graph, decisions };
}
