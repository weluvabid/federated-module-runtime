import type { SemanticVersion, VersionRange } from '@federated-module-runtime/contracts';
import semver from 'semver';
import { FMRRuntimeError } from './errors.js';

function invalidVersion(message: string): never {
  throw new FMRRuntimeError({ code: 'INVALID_VERSION', origin: 'registry', message });
}

function invalidRange(message: string): never {
  throw new FMRRuntimeError({ code: 'INVALID_VERSION_RANGE', origin: 'registry', message });
}

function toPlainRecord(
  value: unknown,
  label: string,
  fail: (message: string) => never,
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(`${label} must be an object`);
  }

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) {
    fail(`${label} must be a plain object`);
  }

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') {
      fail(`${label} must not contain symbol properties`);
    }

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      fail(`${label}.${key} must be an enumerable data property`);
    }
  }

  return value as Record<string, unknown>;
}

export function versionToString(version: SemanticVersion): string {
  const base = `${version.major}.${version.minor}.${version.patch}`;

  return version.prerelease?.length ? `${base}-${version.prerelease.join('.')}` : base;
}

export function validateSemanticVersion(
  value: unknown,
  label = 'version',
): asserts value is SemanticVersion {
  const version = toPlainRecord(value, label, invalidVersion);

  for (const key of Object.keys(version)) {
    if (!['major', 'minor', 'patch', 'prerelease'].includes(key)) {
      invalidVersion(`${label} contains unsupported property '${key}'`);
    }
  }

  for (const part of ['major', 'minor', 'patch'] as const) {
    if (!Number.isSafeInteger(version[part]) || (version[part] as number) < 0) {
      invalidVersion(`${label}.${part} must be a non-negative safe integer`);
    }
  }

  if (version['prerelease'] !== undefined) {
    if (!Array.isArray(version['prerelease'])) {
      invalidVersion(`${label}.prerelease must be an array`);
    }

    for (let index = 0; index < version['prerelease'].length; index += 1) {
      if (!Object.hasOwn(version['prerelease'], index)) {
        invalidVersion(`${label}.prerelease contains a sparse entry at index ${index}`);
      }

      const identifier: unknown = version['prerelease'][index];

      if (typeof identifier === 'number') {
        if (!Number.isSafeInteger(identifier) || identifier < 0) {
          invalidVersion(`${label}.prerelease[${index}] must be a non-negative safe integer`);
        }
      } else if (typeof identifier === 'string') {
        if (identifier.length === 0) {
          invalidVersion(`${label}.prerelease[${index}] must not be empty`);
        }
      } else {
        invalidVersion(`${label}.prerelease[${index}] must be a string or number`);
      }
    }
  }

  if (semver.valid(versionToString(value as SemanticVersion), { loose: false }) === null) {
    invalidVersion(`${label} is not a valid semantic version`);
  }
}

export function validateVersionRange(
  value: unknown,
  label = 'version range',
): asserts value is VersionRange {
  const range = toPlainRecord(value, label, invalidRange);

  assertAllowedKeys(range, ['lower', 'upper', 'excluded', 'includePrerelease'], label);

  if (Reflect.ownKeys(range).length === 0) {
    invalidRange(`${label} must specify at least one range constraint or prerelease policy`);
  }

  if (range['lower'] !== undefined) {
    validateBound(range['lower'], `${label}.lower`);
  }

  if (range['upper'] !== undefined) {
    validateBound(range['upper'], `${label}.upper`);
  }

  if (range['excluded'] !== undefined) {
    if (!Array.isArray(range['excluded'])) {
      invalidRange(`${label}.excluded must be an array`);
    }

    for (let index = 0; index < range['excluded'].length; index += 1) {
      if (!Object.hasOwn(range['excluded'], index)) {
        invalidRange(`${label}.excluded contains a sparse entry at index ${index}`);
      }

      try {
        validateSemanticVersion(range['excluded'][index], `${label}.excluded[${index}]`);
      } catch (error) {
        invalidRange(
          error instanceof Error ? error.message : `${label}.excluded[${index}] is invalid`,
        );
      }
    }
  }

  if (range['includePrerelease'] !== undefined && typeof range['includePrerelease'] !== 'boolean') {
    invalidRange(`${label}.includePrerelease must be a boolean`);
  }

  if (range['lower'] !== undefined && range['upper'] !== undefined) {
    const lower = range['lower'] as { version: SemanticVersion; inclusive: boolean };
    const upper = range['upper'] as { version: SemanticVersion; inclusive: boolean };
    const comparison = compareVersions(lower.version, upper.version);

    if (comparison > 0 || (comparison === 0 && (!lower.inclusive || !upper.inclusive))) {
      invalidRange(`${label} has an empty or inverted interval`);
    }
  }
}

function assertAllowedKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      invalidRange(`${label} contains unsupported property '${key}'`);
    }
  }
}

function validateBound(value: unknown, label: string): void {
  const bound = toPlainRecord(value, label, invalidRange);

  assertAllowedKeys(bound, ['version', 'inclusive'], label);

  try {
    validateSemanticVersion(bound['version'], `${label}.version`);
  } catch (error) {
    invalidRange(error instanceof Error ? error.message : `${label}.version is invalid`);
  }

  if (typeof bound['inclusive'] !== 'boolean') {
    invalidRange(`${label}.inclusive must be a boolean`);
  }
}

/** Delegates SemVer precedence to node-semver after validating FMR's structured value. */
export function compareVersions(left: SemanticVersion, right: SemanticVersion): -1 | 0 | 1 {
  try {
    return semver.compare(versionToString(left), versionToString(right)) as -1 | 0 | 1;
  } catch (error) {
    invalidVersion(error instanceof Error ? error.message : 'version comparison failed');
  }
}

function toSemverRange(range: VersionRange): string {
  const comparators: string[] = [];

  if (range.lower !== undefined) {
    comparators.push(
      `${range.lower.inclusive ? '>=' : '>'}${versionToString(range.lower.version)}`,
    );
  }

  if (range.upper !== undefined) {
    comparators.push(
      `${range.upper.inclusive ? '<=' : '<'}${versionToString(range.upper.version)}`,
    );
  }

  return comparators.length === 0 ? '*' : comparators.join(' ');
}

export function satisfiesVersionRange(version: SemanticVersion, range: VersionRange): boolean {
  if (version.prerelease?.length && range.includePrerelease !== true) {
    return false;
  }

  const candidate = versionToString(version);
  const matchesInterval = semver.satisfies(candidate, toSemverRange(range), {
    includePrerelease: range.includePrerelease === true,
  });

  if (!matchesInterval) {
    return false;
  }

  // FMR's structured contract supports exact exclusions independently of interval bounds.
  return !(range.excluded ?? []).some((excluded) =>
    semver.eq(candidate, versionToString(excluded)),
  );
}
