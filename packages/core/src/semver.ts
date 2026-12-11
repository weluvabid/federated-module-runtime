import type { SemanticVersion, VersionRange } from '@federated-module-runtime/contracts';
import semver from 'semver';
import { FMRRuntimeError } from './errors.js';

function invalidVersion(message: string, cause?: unknown): never {
  throw new FMRRuntimeError({
    code: 'INVALID_VERSION',
    origin: 'registry',
    message,
    ...(cause === undefined ? {} : { cause }),
  });
}

function invalidRange(message: string, cause?: unknown): never {
  throw new FMRRuntimeError({
    code: 'INVALID_VERSION_RANGE',
    origin: 'registry',
    message,
    ...(cause === undefined ? {} : { cause }),
  });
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

  const snapshot: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') {
      fail(`${label} must not contain symbol properties`);
    }

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      fail(`${label}.${key} must be an enumerable data property`);
    }

    snapshot[key] = descriptor.value;
  }

  return snapshot;
}

function arrayItems(
  value: unknown,
  label: string,
  fail: (message: string) => never,
): readonly unknown[] {
  if (!Array.isArray(value)) {
    fail(`${label} must be an array`);
  }

  if (Object.getPrototypeOf(value) !== Array.prototype) {
    fail(`${label} must be a standard array`);
  }

  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');

  if (!lengthDescriptor || !('value' in lengthDescriptor)) {
    fail(`${label} has an invalid length`);
  }

  const length = lengthDescriptor.value as number;
  const items: unknown[] = [];

  for (const key of Reflect.ownKeys(value)) {
    if (key === 'length') {
      continue;
    }

    if (typeof key !== 'string' || !/^(0|[1-9]\\d*)$/.test(key) || Number(key) >= length) {
      fail(`${label} contains a non-index array property`);
    }

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      fail(`${label}[${key}] must be an enumerable data property`);
    }
  }

  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

    if (!descriptor) {
      fail(`${label} contains a sparse entry at index ${index}`);
    }

    if (!descriptor.enumerable || !('value' in descriptor)) {
      fail(`${label}[${index}] must be an enumerable data property`);
    }

    items.push(descriptor.value);
  }

  return items;
}

function rethrowValidationFailure(
  error: unknown,
  code: 'INVALID_VERSION' | 'INVALID_VERSION_RANGE',
  fallback: string,
): never {
  if (error instanceof FMRRuntimeError) {
    throw error;
  }

  if (code === 'INVALID_VERSION') {
    invalidVersion(fallback, error);
  }

  invalidRange(fallback, error);
}

export function versionToString(version: SemanticVersion): string {
  const base = `${version.major}.${version.minor}.${version.patch}`;

  return version.prerelease?.length ? `${base}-${version.prerelease.join('.')}` : base;
}

export function validateSemanticVersion(
  value: unknown,
  label = 'version',
): asserts value is SemanticVersion {
  try {
    validateSemanticVersionUnsafe(value, label);
  } catch (error) {
    rethrowValidationFailure(error, 'INVALID_VERSION', `${label} could not be inspected safely`);
  }
}

function validateSemanticVersionUnsafe(value: unknown, label: string): void {
  normalizeSemanticVersion(value, label);
}

function normalizeSemanticVersion(value: unknown, label: string): SemanticVersion {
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

  const prerelease =
    version['prerelease'] === undefined
      ? undefined
      : arrayItems(version['prerelease'], `${label}.prerelease`, invalidVersion);

  if (prerelease !== undefined) {
    for (let index = 0; index < prerelease.length; index += 1) {
      const identifier = prerelease[index];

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

  const normalized: SemanticVersion = {
    major: version['major'] as number,
    minor: version['minor'] as number,
    patch: version['patch'] as number,
    ...(prerelease === undefined ? {} : { prerelease: prerelease as readonly (string | number)[] }),
  };

  if (semver.valid(versionToString(normalized), { loose: false }) === null) {
    invalidVersion(`${label} is not a valid semantic version`);
  }

  return normalized;
}

export function validateVersionRange(
  value: unknown,
  label = 'version range',
): asserts value is VersionRange {
  try {
    validateVersionRangeUnsafe(value, label);
  } catch (error) {
    rethrowValidationFailure(
      error,
      'INVALID_VERSION_RANGE',
      `${label} could not be inspected safely`,
    );
  }
}

function validateVersionRangeUnsafe(value: unknown, label: string): void {
  const range = toPlainRecord(value, label, invalidRange);

  assertAllowedKeys(range, ['lower', 'upper', 'excluded', 'includePrerelease'], label);

  if (Reflect.ownKeys(range).length === 0) {
    invalidRange(`${label} must specify at least one range constraint or prerelease policy`);
  }

  const lower =
    range['lower'] === undefined ? undefined : validateBound(range['lower'], `${label}.lower`);
  const upper =
    range['upper'] === undefined ? undefined : validateBound(range['upper'], `${label}.upper`);

  if (range['excluded'] !== undefined) {
    const excluded = arrayItems(range['excluded'], `${label}.excluded`, invalidRange);

    for (let index = 0; index < excluded.length; index += 1) {
      try {
        normalizeSemanticVersion(excluded[index], `${label}.excluded[${index}]`);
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

  if (lower !== undefined && upper !== undefined) {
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

function validateBound(
  value: unknown,
  label: string,
): { readonly version: SemanticVersion; readonly inclusive: boolean } {
  const bound = toPlainRecord(value, label, invalidRange);

  assertAllowedKeys(bound, ['version', 'inclusive'], label);

  let version: SemanticVersion;

  try {
    version = normalizeSemanticVersion(bound['version'], `${label}.version`);
  } catch (error) {
    invalidRange(error instanceof Error ? error.message : `${label}.version is invalid`);
  }

  if (typeof bound['inclusive'] !== 'boolean') {
    invalidRange(`${label}.inclusive must be a boolean`);
  }

  return { version, inclusive: bound['inclusive'] };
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
