import { Graph, alg } from '@dagrejs/graphlib';
import type {
  ModuleId,
  ResolvedDependency,
  ResolvedModule,
  ResolvedPlan,
} from '@federated-module-runtime/contracts';
import { compareText, type NormalizedInput } from './planner-input.js';
import { plannerError, type ResolutionAttemptResult } from './planner-attempt.js';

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

export function finalizeResolutionPlan(
  input: NormalizedInput,
  attempt: ResolutionAttemptResult,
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
