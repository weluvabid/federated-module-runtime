import type {
  ModuleManifest,
  ModuleId,
  RegistrySnapshot,
  SemanticVersion,
} from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from './errors.js';
import { assertModuleId, normalizeManifest, canonicalManifest } from './manifest.js';
import { compareVersions, validateSemanticVersion, versionToString } from './semver.js';

export interface ModuleRegistryOptions {
  /** Stable caller-assigned registry identity, used to namespace snapshot revisions. */
  readonly id: string;
}

export interface RegistryMutationResult {
  readonly changed: boolean;
  readonly revision: number;
}

function assertRegistryId(id: string): void {
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id.length > 128 ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)
  ) {
    throw new FMRRuntimeError({
      code: 'REGISTRY_CONFLICT',
      origin: 'registry',
      message:
        'registry id must be 1–128 characters using letters, numbers, dot, underscore, colon or hyphen',
    });
  }
}

function versionKey(version: SemanticVersion): string {
  return versionToString(version);
}

function compareManifestOrder(left: ModuleManifest, right: ModuleManifest): number {
  if (left.id < right.id) {
    return -1;
  }

  if (left.id > right.id) {
    return 1;
  }

  return compareVersions(left.version, right.version);
}

/**
 * Synchronous, in-memory registry. Mutations are atomic within the JS turn;
 * snapshots are immutable and remain valid after subsequent mutations.
 */
export class ModuleRegistry {
  readonly id!: string;
  #modules = new Map<ModuleId, Map<string, ModuleManifest>>();
  #revision = 0;
  #snapshot: RegistrySnapshot | undefined;

  constructor(options: ModuleRegistryOptions) {
    assertRegistryId(options.id);
    Object.defineProperty(this, 'id', {
      value: options.id,
      enumerable: true,
      writable: false,
      configurable: false,
    });
  }

  get revision(): number {
    return this.#revision;
  }

  get size(): number {
    let count = 0;

    for (const versions of this.#modules.values()) {
      count += versions.size;
    }

    return count;
  }

  has(moduleId: ModuleId, version?: SemanticVersion): boolean {
    assertModuleId(moduleId);

    if (version !== undefined) {
      validateSemanticVersion(version);
    }

    const versions = this.#modules.get(moduleId);

    return version === undefined
      ? (versions?.size ?? 0) > 0
      : (versions?.has(versionKey(version)) ?? false);
  }

  get(moduleId: ModuleId, version: SemanticVersion): ModuleManifest | undefined {
    assertModuleId(moduleId);
    validateSemanticVersion(version);

    return this.#modules.get(moduleId)?.get(versionKey(version));
  }

  getVersions(moduleId: ModuleId): readonly ModuleManifest[] {
    assertModuleId(moduleId);
    const versions = this.#modules.get(moduleId);

    if (!versions) {
      return Object.freeze([]);
    }

    return Object.freeze(
      [...versions.values()].sort((a, b) => compareVersions(b.version, a.version)),
    );
  }

  register(input: unknown): RegistryMutationResult {
    return this.registerMany([input]);
  }

  /** Validates the entire batch before committing any mutation. */
  registerMany(inputs: readonly unknown[]): RegistryMutationResult {
    if (!Array.isArray(inputs)) {
      throw new FMRRuntimeError({
        code: 'INVALID_MANIFEST',
        origin: 'registry',
        message: 'registerMany expects an array',
      });
    }

    const normalized: ModuleManifest[] = [];

    for (let index = 0; index < inputs.length; index += 1) {
      if (!Object.hasOwn(inputs, index)) {
        throw new FMRRuntimeError({
          code: 'INVALID_MANIFEST',
          origin: 'registry',
          message: `registerMany contains a sparse entry at index ${index}`,
        });
      }

      normalized.push(normalizeManifest(inputs[index]));
    }

    const staged = new Map<string, ModuleManifest>();

    for (const manifest of normalized) {
      const key = `${manifest.id}\u0000${versionKey(manifest.version)}`;
      const withinBatch = staged.get(key);

      if (withinBatch) {
        if (canonicalManifest(withinBatch) !== canonicalManifest(manifest)) {
          throw this.conflict(
            manifest,
            'batch contains different artifacts for the same module version',
          );
        }

        continue;
      }

      staged.set(key, manifest);
      const existing = this.#modules.get(manifest.id)?.get(versionKey(manifest.version));

      if (existing && canonicalManifest(existing) !== canonicalManifest(manifest)) {
        throw this.conflict(
          manifest,
          'module version is already registered with different metadata or artifact identity',
        );
      }
    }

    const additions = [...staged.values()].filter(
      (manifest) => !this.#modules.get(manifest.id)?.has(versionKey(manifest.version)),
    );

    if (additions.length === 0) {
      return Object.freeze({ changed: false, revision: this.#revision });
    }

    const next = new Map(this.#modules);

    for (const manifest of additions) {
      const current = next.get(manifest.id);
      const versions = current ? new Map(current) : new Map<string, ModuleManifest>();

      versions.set(versionKey(manifest.version), manifest);
      next.set(manifest.id, versions);
    }

    this.#modules = next;
    this.#revision += 1;
    this.#snapshot = undefined;

    return Object.freeze({ changed: true, revision: this.#revision });
  }

  unregister(
    moduleId: ModuleId,
    version: SemanticVersion,
    expectedArtifactId?: string,
  ): RegistryMutationResult {
    assertModuleId(moduleId);
    validateSemanticVersion(version);
    const key = versionKey(version);
    const existing = this.#modules.get(moduleId)?.get(key);

    if (!existing) {
      return Object.freeze({ changed: false, revision: this.#revision });
    }

    if (expectedArtifactId !== undefined && existing.artifact.id !== expectedArtifactId) {
      throw new FMRRuntimeError({
        code: 'REGISTRY_CONFLICT',
        origin: 'registry',
        moduleId,
        message: `refusing to unregister ${moduleId}@${key}: artifact identity changed`,
      });
    }

    const next = new Map(this.#modules);
    const versions = new Map(next.get(moduleId));

    versions.delete(key);

    if (versions.size === 0) {
      next.delete(moduleId);
    } else {
      next.set(moduleId, versions);
    }

    this.#modules = next;
    this.#revision += 1;
    this.#snapshot = undefined;

    return Object.freeze({ changed: true, revision: this.#revision });
  }

  snapshot(): RegistrySnapshot {
    if (this.#snapshot) {
      return this.#snapshot;
    }

    const manifests = [...this.#modules.values()]
      .flatMap((versions) => [...versions.values()])
      .sort(compareManifestOrder);

    this.#snapshot = Object.freeze({
      id: `${this.id}@${this.#revision}`,
      manifests: Object.freeze(manifests),
    });

    return this.#snapshot;
  }

  private conflict(manifest: ModuleManifest, reason: string): FMRRuntimeError {
    return new FMRRuntimeError({
      code: 'REGISTRY_CONFLICT',
      origin: 'registry',
      moduleId: manifest.id,
      message: `${manifest.id}@${versionKey(manifest.version)}: ${reason}`,
    });
  }
}
