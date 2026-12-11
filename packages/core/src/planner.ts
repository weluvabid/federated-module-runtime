import { Graph, alg } from '@dagrejs/graphlib';
import type {
  ModuleId,
  ModuleRequest,
  RegistrySnapshot,
  ResolutionPolicy,
  ResolvedDependency,
  ResolvedModule,
  ResolvedPlan,
} from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from './errors.js';
import { compareText, normalizePlannerInput, type NormalizedInput } from './planner-input.js';
import {
  createResolutionPlanAttempt,
  plannerError,
  type ResolutionChoice,
} from './planner-attempt.js';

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

function finalizeResolutionPlan(
  input: NormalizedInput,
  attempt: ReturnType<typeof createResolutionPlanAttempt>,
): ResolvedPlan {
  const { chosen, graph, decisions } = attempt;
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
      return finalizeResolutionPlan(
        input,
        createResolutionPlanAttempt(input, forcedVersions, choices),
      );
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
