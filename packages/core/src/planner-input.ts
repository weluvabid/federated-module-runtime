import type {
  CapabilityDeclaration,
  CapabilityProviderSelection,
  ModuleId,
  ModuleManifest,
  ModuleRequest,
  RegistrySnapshot,
  ResolutionPolicy,
  SemanticVersion,
  VersionRange,
} from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from './errors.js';
import { assertModuleId, normalizeManifest } from './manifest.js';
import {
  compareVersions,
  validateSemanticVersion,
  validateVersionRange,
  versionToString,
} from './semver.js';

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

export interface NormalizedInput {
  readonly snapshotId: string;
  readonly manifests: ReadonlyMap<ModuleId, readonly ModuleManifest[]>;
  readonly requests: readonly ModuleRequest[];
  readonly policy: ResolutionPolicy;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) {
    return false;
  }

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') {
      return false;
    }

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      return false;
    }
  }

  return true;
}

function assertKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw plannerError('DEPENDENCY_CONFLICT', `${label} contains unsupported property '${key}'`);
    }
  }
}

export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function compareManifestDescending(left: ModuleManifest, right: ModuleManifest): number {
  return (
    compareVersions(right.version, left.version) || compareText(left.artifact.id, right.artifact.id)
  );
}

export function rangeKey(range: VersionRange): string {
  const lower =
    range.lower === undefined
      ? ''
      : `${range.lower.inclusive ? '[' : '('}${versionToString(range.lower.version)}`;
  const upper =
    range.upper === undefined
      ? ''
      : `${versionToString(range.upper.version)}${range.upper.inclusive ? ']' : ')'}`;
  const excluded = [...(range.excluded ?? [])].map(versionToString).sort(compareText);

  return `${lower},${upper}|${excluded.join(',')}|${
    range.includePrerelease === true ? 'pre' : 'stable'
  }`;
}

function normalizeDeclaration(value: unknown, label: string): CapabilityDeclaration {
  if (!isRecord(value)) {
    throw plannerError('CAPABILITY_UNAVAILABLE', `${label} must be an object`);
  }

  assertKeys(value, ['id', 'version'], label);
  const id = value['id'];

  if (typeof id !== 'string' || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(id) || id.length > 160) {
    throw plannerError('CAPABILITY_UNAVAILABLE', `${label}.id is invalid`);
  }

  validateSemanticVersion(value['version'], `${label}.version`);
  const sourceVersion = value['version'] as SemanticVersion;
  const version: SemanticVersion = Object.freeze({
    major: sourceVersion.major,
    minor: sourceVersion.minor,
    patch: sourceVersion.patch,
    ...(sourceVersion.prerelease === undefined
      ? {}
      : { prerelease: Object.freeze([...sourceVersion.prerelease]) }),
  });

  return Object.freeze({ id, version });
}

function normalizePolicy(value: unknown): ResolutionPolicy {
  if (!isRecord(value)) {
    throw plannerError('DEPENDENCY_CONFLICT', 'resolution policy must be an object');
  }

  assertKeys(value, ['revision', 'capabilityProviders', 'hostCapabilities'], 'resolution policy');
  const revision = value['revision'];

  if (typeof revision !== 'string' || revision.length === 0 || revision.length > 128) {
    throw plannerError(
      'DEPENDENCY_CONFLICT',
      'resolution policy revision must be a non-empty string of at most 128 characters',
    );
  }

  const selections: CapabilityProviderSelection[] = [];
  const selectionIds = new Set<string>();
  const rawSelections = value['capabilityProviders'] ?? [];

  if (!Array.isArray(rawSelections)) {
    throw plannerError(
      'DEPENDENCY_CONFLICT',
      'resolution policy capabilityProviders must be an array',
    );
  }

  for (let index = 0; index < rawSelections.length; index += 1) {
    if (!Object.hasOwn(rawSelections, index) || !isRecord(rawSelections[index])) {
      throw plannerError('DEPENDENCY_CONFLICT', `capabilityProviders[${index}] must be an object`);
    }

    const selection = rawSelections[index] as Record<string, unknown>;

    assertKeys(selection, ['capabilityId', 'provider'], `capabilityProviders[${index}]`);
    const capabilityId = selection['capabilityId'];
    const provider = selection['provider'];

    if (typeof capabilityId !== 'string' || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(capabilityId)) {
      throw plannerError(
        'DEPENDENCY_CONFLICT',
        `capabilityProviders[${index}].capabilityId is invalid`,
      );
    }

    if (selectionIds.has(capabilityId)) {
      throw plannerError(
        'DEPENDENCY_CONFLICT',
        `multiple provider selections were supplied for capability '${capabilityId}'`,
      );
    }

    selectionIds.add(capabilityId);

    if (!isRecord(provider)) {
      throw plannerError(
        'DEPENDENCY_CONFLICT',
        `capabilityProviders[${index}].provider must be an object`,
      );
    }

    if (provider['kind'] === 'host') {
      assertKeys(provider, ['kind'], `capabilityProviders[${index}].provider`);
      selections.push(Object.freeze({ capabilityId, provider: Object.freeze({ kind: 'host' }) }));
    } else if (provider['kind'] === 'module') {
      assertKeys(provider, ['kind', 'moduleId'], `capabilityProviders[${index}].provider`);
      assertModuleId(provider['moduleId'], `capabilityProviders[${index}].provider.moduleId`);
      selections.push(
        Object.freeze({
          capabilityId,
          provider: Object.freeze({ kind: 'module', moduleId: provider['moduleId'] }),
        }),
      );
    } else {
      throw plannerError(
        'DEPENDENCY_CONFLICT',
        `capabilityProviders[${index}] has an unsupported provider kind`,
      );
    }
  }

  const hostCapabilities: CapabilityDeclaration[] = [];
  const rawHostCapabilities = value['hostCapabilities'] ?? [];

  if (!Array.isArray(rawHostCapabilities)) {
    throw plannerError(
      'DEPENDENCY_CONFLICT',
      'resolution policy hostCapabilities must be an array',
    );
  }

  for (let index = 0; index < rawHostCapabilities.length; index += 1) {
    if (!Object.hasOwn(rawHostCapabilities, index)) {
      throw plannerError(
        'DEPENDENCY_CONFLICT',
        `hostCapabilities contains a sparse entry at index ${index}`,
      );
    }

    hostCapabilities.push(
      normalizeDeclaration(rawHostCapabilities[index], `hostCapabilities[${index}]`),
    );
  }

  hostCapabilities.sort(
    (left, right) => compareText(left.id, right.id) || compareVersions(left.version, right.version),
  );

  return Object.freeze({
    revision,
    capabilityProviders: Object.freeze(selections),
    hostCapabilities: Object.freeze(hostCapabilities),
  });
}

function normalizeRequest(value: unknown, index: number): ModuleRequest {
  if (!isRecord(value)) {
    throw plannerError('DEPENDENCY_CONFLICT', `requests[${index}] must be an object`);
  }

  assertKeys(value, ['moduleId', 'version'], `requests[${index}]`);
  assertModuleId(value['moduleId'], `requests[${index}].moduleId`);
  validateVersionRange(value['version'], `requests[${index}].version`);

  return Object.freeze({
    moduleId: value['moduleId'],
    version: value['version'] as VersionRange,
  });
}

export function normalizePlannerInput(
  snapshot: RegistrySnapshot,
  requests: readonly ModuleRequest[],
  policy: ResolutionPolicy,
): NormalizedInput {
  if (!isRecord(snapshot)) {
    throw plannerError('DEPENDENCY_CONFLICT', 'registry snapshot is invalid');
  }

  assertKeys(snapshot, ['id', 'manifests'], 'registry snapshot');

  if (
    typeof snapshot['id'] !== 'string' ||
    snapshot['id'].length === 0 ||
    !Array.isArray(snapshot['manifests'])
  ) {
    throw plannerError('DEPENDENCY_CONFLICT', 'registry snapshot is invalid');
  }

  if (!Array.isArray(requests)) {
    throw plannerError('DEPENDENCY_CONFLICT', 'module requests must be an array');
  }

  const byModule = new Map<ModuleId, ModuleManifest[]>();
  const identities = new Set<string>();

  for (let index = 0; index < snapshot.manifests.length; index += 1) {
    if (!Object.hasOwn(snapshot.manifests, index)) {
      throw plannerError(
        'DEPENDENCY_CONFLICT',
        `registry snapshot contains a sparse manifest at index ${index}`,
      );
    }

    const manifest = normalizeManifest(snapshot.manifests[index]);
    const identity = `${manifest.id}\u0000${versionToString(manifest.version)}`;

    if (identities.has(identity)) {
      throw plannerError(
        'DUPLICATE_MODULE',
        `registry snapshot contains duplicate ${manifest.id}@${versionToString(manifest.version)}`,
        manifest.id,
      );
    }

    identities.add(identity);
    const versions = byModule.get(manifest.id) ?? [];

    versions.push(manifest);
    byModule.set(manifest.id, versions);
  }

  for (const versions of byModule.values()) {
    versions.sort(compareManifestDescending);
  }

  const normalizedRequests: ModuleRequest[] = [];

  for (let index = 0; index < requests.length; index += 1) {
    if (!Object.hasOwn(requests, index)) {
      throw plannerError(
        'DEPENDENCY_CONFLICT',
        `module requests contain a sparse entry at index ${index}`,
      );
    }

    normalizedRequests.push(normalizeRequest(requests[index], index));
  }

  normalizedRequests.sort(
    (left, right) =>
      compareText(left.moduleId, right.moduleId) ||
      compareText(rangeKey(left.version), rangeKey(right.version)),
  );

  return {
    snapshotId: snapshot.id,
    manifests: byModule,
    requests: normalizedRequests,
    policy: normalizePolicy(policy),
  };
}
