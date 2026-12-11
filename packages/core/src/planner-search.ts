import type { ModuleId, ResolvedPlan } from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from './errors.js';
import {
  createResolutionPlanAttempt,
  plannerError,
  type ResolutionChoice,
} from './planner-attempt.js';
import { finalizeResolutionPlan } from './planner-graph.js';
import type { NormalizedInput } from './planner-input.js';

const MAX_RESOLUTION_ATTEMPTS = 4096;

/**
 * Coordinates deterministic, bounded backtracking across complete resolution attempts.
 * Candidate ordering and attempt-local decisions remain owned by the attempt engine.
 */
export function searchResolutionPlan(input: NormalizedInput): ResolvedPlan {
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
