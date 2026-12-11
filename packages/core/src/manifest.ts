import type {
  CapabilityDeclaration,
  CapabilityRequirement,
  IntegrationDescriptor,
  JsonObject,
  JsonValue,
  ModuleDependency,
  ModuleManifest,
} from '@federated-module-runtime/contracts';
import { FMRRuntimeError, invalidManifest } from './errors.js';
import { validateSemanticVersion, validateVersionRange } from './semver.js';

const MODULE_ID_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const INTEGRATION_ID_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const INTEGRITY_LENGTHS: Readonly<Record<string, number>> = Object.freeze({
  sha256: 32,
  sha384: 48,
  sha512: 64,
});
const MAX_METADATA_DEPTH = 64;
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidManifest(`${label} must be an object`);
  }

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) {
    throw invalidManifest(`${label} must be a plain object`);
  }

  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') {
      throw invalidManifest(`${label} must not contain symbol properties`);
    }

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      throw invalidManifest(`${label}.${key} must be an enumerable data property`);
    }

    result[key] = descriptor.value;
  }

  return result;
}

function arrayItems(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw invalidManifest(`${label} must be an array`);
  }

  if (Object.getPrototypeOf(value) !== Array.prototype) {
    throw invalidManifest(`${label} must be a standard array`);
  }

  const items: unknown[] = [];

  for (const key of Reflect.ownKeys(value)) {
    if (key === 'length') {
      continue;
    }

    if (typeof key !== 'string' || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) {
      throw invalidManifest(`${label} contains a non-index array property`);
    }

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      throw invalidManifest(`${label}[${key}] must be an enumerable data property`);
    }
  }

  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

    if (!descriptor) {
      throw invalidManifest(`${label} contains a sparse array`);
    }

    if (!descriptor.enumerable || !('value' in descriptor)) {
      throw invalidManifest(`${label}[${index}] must be an enumerable data property`);
    }

    items.push(descriptor.value);
  }

  return items;
}

function assertKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw invalidManifest(`${label} contains unsupported property '${key}'`);
    }
  }
}

export function assertModuleId(value: unknown, label = 'module id'): asserts value is string {
  assertIdentifier(value, label, MODULE_ID_PATTERN);
}

function assertIdentifier(
  value: unknown,
  label: string,
  pattern = MODULE_ID_PATTERN,
): asserts value is string {
  if (typeof value !== 'string' || value.length > 160 || !pattern.test(value)) {
    throw invalidManifest(`${label} must be a lowercase identifier (maximum 160 characters)`);
  }
}

function cloneJson(
  value: unknown,
  label: string,
  ancestors = new Set<object>(),
  depth = 0,
): JsonValue {
  if (depth > MAX_METADATA_DEPTH) {
    throw invalidManifest(`${label} exceeds maximum metadata depth`);
  }

  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw invalidManifest(`${label} contains a non-finite number`);
    }

    return value;
  }

  if (typeof value !== 'object') {
    throw invalidManifest(`${label} is not JSON-compatible`);
  }

  if (ancestors.has(value)) {
    throw invalidManifest(`${label} contains a circular reference`);
  }

  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      const result = arrayItems(value, label).map((item, index) =>
        cloneJson(item, `${label}[${index}]`, ancestors, depth + 1),
      );

      return Object.freeze(result);
    }

    const source = record(value, label);
    const result: Record<string, JsonValue> = {};

    for (const key of Object.keys(source).sort()) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
        throw invalidManifest(`${label} contains forbidden key '${key}'`);
      }

      const descriptor = Object.getOwnPropertyDescriptor(source, key);

      if (!descriptor || !('value' in descriptor)) {
        throw invalidManifest(`${label}.${key} must be a data property`);
      }

      result[key] = cloneJson(descriptor.value, `${label}.${key}`, ancestors, depth + 1);
    }

    return Object.freeze(result);
  } finally {
    ancestors.delete(value);
  }
}

function validateDescriptor(value: unknown, label: string): asserts value is IntegrationDescriptor {
  const descriptor = record(value, label);

  assertKeys(descriptor, ['id', 'options'], label);
  assertIdentifier(descriptor['id'], `${label}['id']`, INTEGRATION_ID_PATTERN);

  if (descriptor['options'] !== undefined) {
    const options = record(descriptor['options'], `${label}.options`);

    cloneJson(options, `${label}['options']`);
  }
}

function validateDependencies(value: unknown): asserts value is readonly ModuleDependency[] {
  const items = arrayItems(value, 'dependencies');
  const seen = new Set<string>();

  items.forEach((item, index) => {
    const dependency = record(item, `dependencies[${index}]`);

    assertKeys(dependency, ['moduleId', 'version', 'optional'], `dependencies[${index}]`);
    assertIdentifier(dependency['moduleId'], `dependencies[${index}]['moduleId']`);

    if (seen.has(dependency['moduleId'] as string)) {
      throw invalidManifest(`duplicate dependency '${dependency['moduleId'] as string}'`);
    }

    seen.add(dependency['moduleId'] as string);
    validateVersionRange(dependency['version'], `dependencies[${index}].version`);

    if (dependency['optional'] !== undefined && typeof dependency['optional'] !== 'boolean') {
      throw invalidManifest(`dependencies[${index}].optional must be a boolean`);
    }
  });
}

function validateCapabilities(
  value: unknown,
  label: string,
  requirement: boolean,
): asserts value is readonly (CapabilityRequirement | CapabilityDeclaration)[] {
  const items = arrayItems(value, label);
  const seen = new Set<string>();

  items.forEach((item, index) => {
    const capability = record(item, `${label}[${index}]`);

    assertKeys(
      capability,
      requirement ? ['id', 'version', 'optional'] : ['id', 'version'],
      `${label}[${index}]`,
    );
    assertIdentifier(capability['id'], `${label}[${index}]['id']`);

    if (seen.has(capability['id'] as string)) {
      throw invalidManifest(`duplicate capability '${capability['id'] as string}' in ${label}`);
    }

    seen.add(capability['id'] as string);

    if (requirement) {
      validateVersionRange(capability['version'], `${label}[${index}].version`);

      if (capability['optional'] !== undefined && typeof capability['optional'] !== 'boolean') {
        throw invalidManifest(`${label}[${index}].optional must be a boolean`);
      }
    } else {
      validateSemanticVersion(capability['version'], `${label}[${index}].version`);
    }
  });
}

function validateIntegrity(value: unknown): asserts value is string {
  if (typeof value !== 'string') {
    throw invalidManifest('artifact.integrity must be a string');
  }

  const separator = value.indexOf('-');

  if (separator <= 0) {
    throw invalidManifest('artifact.integrity must use an SRI digest');
  }

  const algorithm = value.slice(0, separator);
  const digest = value.slice(separator + 1);
  const expectedLength = INTEGRITY_LENGTHS[algorithm];

  if (expectedLength === undefined) {
    throw invalidManifest(`unsupported integrity algorithm '${algorithm}'`);
  }

  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(digest)) {
    throw invalidManifest('artifact.integrity contains invalid base64');
  }

  if (!isCanonicalBase64(digest)) {
    throw invalidManifest('artifact.integrity contains non-canonical base64');
  }

  if (base64DecodedLength(digest) !== expectedLength) {
    throw invalidManifest(`${algorithm} integrity digest must decode to ${expectedLength} bytes`);
  }
}

function isCanonicalBase64(value: string): boolean {
  if (value.endsWith('==')) {
    const secondSextet = BASE64_ALPHABET.indexOf(value[value.length - 3] ?? '');

    return secondSextet >= 0 && secondSextet % 16 === 0;
  }

  if (value.endsWith('=')) {
    const thirdSextet = BASE64_ALPHABET.indexOf(value[value.length - 2] ?? '');

    return thirdSextet >= 0 && thirdSextet % 4 === 0;
  }

  return true;
}

function base64DecodedLength(value: string): number {
  if (value.length === 0) {
    return 0;
  }

  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;

  return (value.length * 3) / 4 - padding;
}

/** Validates, copies and deeply freezes a manifest so caller mutation cannot alter registry state. */
export function normalizeManifest(input: unknown): ModuleManifest {
  try {
    return normalizeManifestUnsafe(input);
  } catch (error) {
    if (error instanceof FMRRuntimeError) {
      throw error;
    }

    throw invalidManifest('manifest could not be inspected safely', error);
  }
}

function normalizeManifestUnsafe(input: unknown): ModuleManifest {
  const manifest = record(input, 'manifest');

  assertKeys(
    manifest,
    [
      'manifestVersion',
      'contractVersion',
      'id',
      'version',
      'artifact',
      'loader',
      'adapter',
      'dependencies',
      'requires',
      'provides',
    ],
    'manifest',
  );

  if (manifest['manifestVersion'] !== 1) {
    throw invalidManifest('manifestVersion must be 1');
  }

  if (manifest['contractVersion'] !== 1) {
    throw invalidManifest('contractVersion must be 1');
  }

  assertIdentifier(manifest['id'], 'manifest.id');
  validateSemanticVersion(manifest['version'], 'manifest.version');

  const artifact = record(manifest['artifact'], 'manifest.artifact');

  assertKeys(artifact, ['id', 'integrity'], 'manifest.artifact');

  if (
    typeof artifact['id'] !== 'string' ||
    artifact['id'].length === 0 ||
    artifact['id'].length > 256
  ) {
    throw invalidManifest(
      'manifest.artifact.id must be a non-empty string of at most 256 characters',
    );
  }

  validateIntegrity(artifact['integrity']);
  validateDescriptor(manifest['loader'], 'manifest.loader');
  validateDescriptor(manifest['adapter'], 'manifest.adapter');
  validateDependencies(manifest['dependencies']);

  if (manifest['requires'] !== undefined) {
    validateCapabilities(manifest['requires'], 'manifest.requires', true);
  }

  if (manifest['provides'] !== undefined) {
    validateCapabilities(manifest['provides'], 'manifest.provides', false);
  }

  const cloned = cloneJson(manifest, 'manifest') as unknown as ModuleManifest;

  return cloned;
}

/** Stable canonical representation used only for registry idempotency checks. */
export function canonicalManifest(manifest: ModuleManifest): string {
  return JSON.stringify(manifest);
}

export function assertJsonObject(value: unknown, label: string): asserts value is JsonObject {
  try {
    cloneJson(value, label);
  } catch (error) {
    if (error instanceof FMRRuntimeError) {
      throw error;
    }

    throw invalidManifest(`${label} is not JSON-compatible`, error);
  }
}
