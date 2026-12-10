import type { SemanticVersion, VersionRange } from '@federated-module-runtime/contracts';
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

    for (const [index, identifier] of version['prerelease'].entries()) {
      if (typeof identifier === 'number') {
        if (!Number.isSafeInteger(identifier) || identifier < 0) {
          invalidVersion(`${label}.prerelease[${index}] must be a non-negative safe integer`);
        }
      } else if (typeof identifier === 'string') {
        if (identifier.length === 0 || !/^[0-9A-Za-z-]+$/.test(identifier)) {
          invalidVersion(`${label}.prerelease[${index}] is not a valid identifier`);
        }

        if (/^0[0-9]+$/.test(identifier)) {
          invalidVersion(`${label}['prerelease'][${index}] must not contain leading zeroes`);
        }
      } else {
        invalidVersion(`${label}.prerelease[${index}] must be a string or number`);
      }
    }
  }
}

export function validateVersionRange(
  value: unknown,
  label = 'version range',
): asserts value is VersionRange {
  const range = toPlainRecord(value, label, invalidRange);

  assertAllowedKeys(range, ['lower', 'upper', 'excluded', 'includePrerelease'], label);

  if (range['lower'] !== undefined) {
    validateBound(range['lower'], `${label}.lower`);
  }

  if (range['upper'] !== undefined) {
    validateBound(range['upper'], `${label}['upper']`);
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
    const comparison = compareVersions(lower['version'], upper.version);

    if (comparison > 0 || (comparison === 0 && (!lower['inclusive'] || !upper.inclusive))) {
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
  validateSemanticVersion(bound['version'], `${label}['version']`);

  if (typeof bound['inclusive'] !== 'boolean') {
    invalidRange(`${label}.inclusive must be a boolean`);
  }
}

/** Returns -1, 0 or 1 using SemVer precedence (build metadata is not represented). */
export function compareVersions(left: SemanticVersion, right: SemanticVersion): -1 | 0 | 1 {
  for (const part of ['major', 'minor', 'patch'] as const) {
    if (left[part] < right[part]) {
      return -1;
    }

    if (left[part] > right[part]) {
      return 1;
    }
  }

  const a = left.prerelease ?? [];
  const b = right['prerelease'] ?? [];

  if (a.length === 0 && b.length === 0) {
    return 0;
  }

  if (a.length === 0) {
    return 1;
  }

  if (b.length === 0) {
    return -1;
  }

  const length = Math.min(a.length, b.length);

  for (let index = 0; index < length; index += 1) {
    const x = a[index];
    const y = b[index];

    if (x === undefined || y === undefined) {
      invalidVersion('prerelease identifiers must not contain sparse entries');
    }

    if (x === y) {
      continue;
    }

    const xNumeric = typeof x === 'number' || /^\d+$/.test(x);
    const yNumeric = typeof y === 'number' || /^\d+$/.test(y);

    if (xNumeric && yNumeric) {
      const xText = String(x);
      const yText = String(y);

      if (xText.length !== yText.length) {
        return xText.length < yText.length ? -1 : 1;
      }

      return xText < yText ? -1 : 1;
    }

    if (xNumeric) {
      return -1;
    }

    if (yNumeric) {
      return 1;
    }

    return String(x) < String(y) ? -1 : 1;
  }

  if (a.length === b.length) {
    return 0;
  }

  return a.length < b.length ? -1 : 1;
}

export function versionToString(version: SemanticVersion): string {
  const base = `${version.major}.${version.minor}.${version.patch}`;

  return version['prerelease']?.length ? `${base}-${version['prerelease'].join('.')}` : base;
}

export function satisfiesVersionRange(version: SemanticVersion, range: VersionRange): boolean {
  if (version['prerelease']?.length && range['includePrerelease'] !== true) {
    return false;
  }

  if (range['lower'] !== undefined) {
    const comparison = compareVersions(version, range['lower'].version);

    if (comparison < 0 || (comparison === 0 && !range['lower'].inclusive)) {
      return false;
    }
  }

  if (range['upper'] !== undefined) {
    const comparison = compareVersions(version, range['upper']['version']);

    if (comparison > 0 || (comparison === 0 && !range['upper']['inclusive'])) {
      return false;
    }
  }

  return !(range['excluded'] ?? []).some((excluded) => compareVersions(version, excluded) === 0);
}
