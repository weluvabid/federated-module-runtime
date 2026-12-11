import type {
  ModuleRequest,
  RegistrySnapshot,
  ResolutionPolicy,
  ResolvedPlan,
} from '@federated-module-runtime/contracts';
import { normalizePlannerInput } from './planner-input.js';
import { searchResolutionPlan } from './planner-search.js';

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
  return searchResolutionPlan(normalizePlannerInput(snapshot, requests, policy));
}
