import { describe, expect, it } from 'vitest';
import type {
  CapabilityRequirement,
  ModuleDependency,
  ModuleManifest,
  ModuleRequest,
  ResolutionPolicy,
  SemanticVersion,
  VersionRange,
} from '@federated-module-runtime/contracts';
import { FMRRuntimeError } from '../src/errors.js';
import { ModuleRegistry } from '../src/registry.js';
import { createResolutionPlan } from '../src/planner.js';

const version = (major: number, minor = 0, patch = 0): SemanticVersion => ({
  major,
  minor,
  patch,
});

const range = (major: number): VersionRange => ({
  lower: { version: version(major), inclusive: true },
  upper: { version: version(major), inclusive: true },
});

const manifest = (
  id: string,
  major: number,
  options: {
    readonly dependencies?: readonly ModuleDependency[];
    readonly requires?: readonly CapabilityRequirement[];
    readonly provides?: ModuleManifest['provides'];
  } = {},
): ModuleManifest => ({
  manifestVersion: 1,
  contractVersion: 1,
  id,
  version: version(major),
  artifact: {
    id: `${id}-build-${major}`,
    integrity: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  },
  loader: { id: 'native-esm' },
  adapter: { id: 'headless' },
  dependencies: options.dependencies ?? [],
  ...(options.requires === undefined ? {} : { requires: options.requires }),
  ...(options.provides === undefined ? {} : { provides: options.provides }),
});

const policy = (overrides: Partial<ResolutionPolicy> = {}): ResolutionPolicy => ({
  revision: 'policy-1',
  ...overrides,
});

function snapshot(manifests: readonly ModuleManifest[]) {
  const registry = new ModuleRegistry({ id: 'planner-test' });

  registry.registerMany(manifests);

  return registry.snapshot();
}

function plan(
  manifests: readonly ModuleManifest[],
  requests: readonly ModuleRequest[],
  resolutionPolicy = policy(),
) {
  return createResolutionPlan(snapshot(manifests), requests, resolutionPolicy);
}

describe('dependency planner', () => {
  it('selects the highest compatible versions and emits dependency-first stable order', () => {
    const result = plan(
      [
        manifest('app.shell', 1, {
          dependencies: [
            {
              moduleId: 'shared.ui',
              version: { lower: { version: version(1), inclusive: true } },
            },
          ],
        }),
        manifest('shared.ui', 1),
        manifest('shared.ui', 2),
        manifest('shared.ui', 3),
      ],
      [{ moduleId: 'app.shell', version: range(1) }],
    );

    expect(result.modules.map((entry) => entry.manifest.id)).toEqual(['shared.ui', 'app.shell']);
    expect(result.modules[0]?.manifest.version).toEqual(version(3));
    expect(result.modules[1]?.dependencies).toEqual([{ kind: 'module', moduleId: 'shared.ui' }]);
    expect(result.registrySnapshotId).toBe('planner-test@1');
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.modules)).toBe(true);
  });

  it('produces the same plan regardless of registry manifest and root request order', () => {
    const manifests = [
      manifest('app.one', 1, {
        dependencies: [
          {
            moduleId: 'shared.core',
            version: { lower: { version: version(1), inclusive: true } },
          },
        ],
      }),
      manifest('app.two', 1, {
        dependencies: [
          {
            moduleId: 'shared.core',
            version: { lower: { version: version(1), inclusive: true } },
          },
        ],
      }),
      manifest('shared.core', 1),
      manifest('shared.core', 2),
    ];
    const requests = [
      { moduleId: 'app.two', version: range(1) },
      { moduleId: 'app.one', version: range(1) },
    ];

    const first = plan(manifests, requests);
    const second = plan([...manifests].reverse(), [...requests].reverse());

    expect(first).toEqual(second);
  });

  it('backtracks an earlier version choice when a later root adds a compatible constraint', () => {
    const result = plan(
      [
        manifest('app.alpha', 1, {
          dependencies: [
            {
              moduleId: 'shared.core',
              version: { lower: { version: version(1), inclusive: true } },
            },
          ],
        }),
        manifest('app.beta', 1, {
          dependencies: [{ moduleId: 'shared.core', version: range(1) }],
        }),
        manifest('shared.core', 1),
        manifest('shared.core', 2),
      ],
      [
        { moduleId: 'app.alpha', version: range(1) },
        { moduleId: 'app.beta', version: range(1) },
      ],
    );

    expect(
      result.modules.find((entry) => entry.manifest.id === 'shared.core')?.manifest.version,
    ).toEqual(version(1));
    expect(result.modules.map((entry) => entry.manifest.id)).toEqual([
      'shared.core',
      'app.alpha',
      'app.beta',
    ]);
  });

  it('intersects multiple root constraints before selecting a module version', () => {
    const result = plan(
      [manifest('app.shell', 1), manifest('app.shell', 2)],
      [
        {
          moduleId: 'app.shell',
          version: { lower: { version: version(1), inclusive: true } },
        },
        { moduleId: 'app.shell', version: range(1) },
      ],
    );

    expect(result.modules).toHaveLength(1);
    expect(result.modules[0]?.manifest.version).toEqual(version(1));
  });

  it('rejects missing modules and incompatible single-version constraints', () => {
    expect(() => plan([], [{ moduleId: 'app.missing', version: range(1) }])).toThrowError(
      expect.objectContaining({ code: 'MODULE_NOT_FOUND' }),
    );

    expect(() =>
      plan(
        [
          manifest('app.one', 1, {
            dependencies: [{ moduleId: 'shared.core', version: range(1) }],
          }),
          manifest('app.two', 1, {
            dependencies: [{ moduleId: 'shared.core', version: range(2) }],
          }),
          manifest('shared.core', 1),
          manifest('shared.core', 2),
        ],
        [
          { moduleId: 'app.one', version: range(1) },
          { moduleId: 'app.two', version: range(1) },
        ],
      ),
    ).toThrowError(expect.objectContaining({ code: 'DEPENDENCY_CONFLICT' }));
  });

  it('reports a complete dependency cycle path', () => {
    expect(() =>
      plan(
        [
          manifest('app.alpha', 1, { dependencies: [{ moduleId: 'app.beta', version: range(1) }] }),
          manifest('app.beta', 1, { dependencies: [{ moduleId: 'app.gamma', version: range(1) }] }),
          manifest('app.gamma', 1, {
            dependencies: [{ moduleId: 'app.alpha', version: range(1) }],
          }),
        ],
        [{ moduleId: 'app.alpha', version: range(1) }],
      ),
    ).toThrowError(
      expect.objectContaining({
        code: 'DEPENDENCY_CYCLE',
        message: expect.stringContaining('app.alpha -> app.beta -> app.gamma -> app.alpha'),
      }),
    );
  });

  it('detects a self-dependency cycle', () => {
    expect(() =>
      plan(
        [
          manifest('app.self', 1, {
            dependencies: [{ moduleId: 'app.self', version: range(1) }],
          }),
        ],
        [{ moduleId: 'app.self', version: range(1) }],
      ),
    ).toThrowError(
      expect.objectContaining({
        code: 'DEPENDENCY_CYCLE',
        message: expect.stringContaining('app.self -> app.self'),
      }),
    );
  });

  it('omits unavailable and incompatible optional module dependencies', () => {
    const result = plan(
      [
        manifest('app.shell', 1, {
          dependencies: [
            { moduleId: 'optional.missing', version: range(1), optional: true },
            { moduleId: 'optional.old', version: range(2), optional: true },
          ],
        }),
        manifest('optional.old', 1),
      ],
      [{ moduleId: 'app.shell', version: range(1) }],
    );

    expect(result.modules).toHaveLength(1);
    expect(result.decisions.filter((decision) => decision.kind === 'omitted-optional')).toEqual([
      expect.objectContaining({
        moduleId: 'optional.missing',
        reason: 'OPTIONAL_DEPENDENCY_UNAVAILABLE',
      }),
      expect.objectContaining({
        moduleId: 'optional.old',
        reason: 'OPTIONAL_DEPENDENCY_INCOMPATIBLE',
      }),
    ]);
  });

  it('resolves a unique module capability provider as a dependency', () => {
    const result = plan(
      [
        manifest('app.checkout', 1, {
          requires: [{ id: 'payments.gateway', version: range(2) }],
        }),
        manifest('platform.payments', 3, {
          provides: [{ id: 'payments.gateway', version: version(2) }],
        }),
      ],
      [{ moduleId: 'app.checkout', version: range(1) }],
    );

    expect(result.modules.map((entry) => entry.manifest.id)).toEqual([
      'platform.payments',
      'app.checkout',
    ]);
    expect(result.modules[1]?.dependencies).toEqual([
      {
        kind: 'capability',
        capabilityId: 'payments.gateway',
        provider: { kind: 'module', moduleId: 'platform.payments' },
      },
    ]);
    expect(result.decisions).toContainEqual(
      expect.objectContaining({
        reason: 'CAPABILITY_PROVIDER',
        capabilityId: 'payments.gateway',
        moduleId: 'platform.payments',
      }),
    );
  });

  it('backtracks across capability-provider module versions when another root constrains them', () => {
    const result = plan(
      [
        manifest('app.alpha', 1, {
          requires: [{ id: 'payments.gateway', version: range(2) }],
        }),
        manifest('app.beta', 1, {
          dependencies: [{ moduleId: 'platform.payments', version: range(1) }],
        }),
        manifest('platform.payments', 1, {
          provides: [{ id: 'payments.gateway', version: version(2) }],
        }),
        manifest('platform.payments', 2, {
          provides: [{ id: 'payments.gateway', version: version(2) }],
        }),
      ],
      [
        { moduleId: 'app.alpha', version: range(1) },
        { moduleId: 'app.beta', version: range(1) },
      ],
    );

    expect(
      result.modules.find((entry) => entry.manifest.id === 'platform.payments')?.manifest.version,
    ).toEqual(version(1));
  });

  it('requires explicit policy when multiple capability providers exist', () => {
    const manifests = [
      manifest('app.checkout', 1, {
        requires: [{ id: 'payments.gateway', version: range(2) }],
      }),
      manifest('platform.alpha', 1, {
        provides: [{ id: 'payments.gateway', version: version(2) }],
      }),
      manifest('platform.beta', 1, {
        provides: [{ id: 'payments.gateway', version: version(2) }],
      }),
    ];
    const request = [{ moduleId: 'app.checkout', version: range(1) }];

    expect(() => plan(manifests, request)).toThrowError(
      expect.objectContaining({ code: 'AMBIGUOUS_CAPABILITY_PROVIDER' }),
    );

    const result = plan(
      manifests,
      request,
      policy({
        capabilityProviders: [
          {
            capabilityId: 'payments.gateway',
            provider: { kind: 'module', moduleId: 'platform.beta' },
          },
        ],
      }),
    );

    expect(result.modules.map((entry) => entry.manifest.id)).toEqual([
      'platform.beta',
      'app.checkout',
    ]);
  });

  it('resolves host capabilities without adding a module to the plan', () => {
    const result = plan(
      [
        manifest('app.checkout', 1, {
          requires: [{ id: 'auth.session', version: range(1) }],
        }),
      ],
      [{ moduleId: 'app.checkout', version: range(1) }],
      policy({
        hostCapabilities: [{ id: 'auth.session', version: version(1) }],
      }),
    );

    expect(result.modules).toHaveLength(1);
    expect(result.modules[0]?.dependencies).toEqual([
      {
        kind: 'capability',
        capabilityId: 'auth.session',
        provider: { kind: 'host' },
      },
    ]);
  });

  it('rejects malformed requests, duplicate snapshot entries and stale policy selections', () => {
    const one = manifest('app.shell', 1);
    const duplicateSnapshot = {
      id: 'duplicate',
      manifests: [one, one],
    };

    expect(() =>
      createResolutionPlan(
        duplicateSnapshot,
        [{ moduleId: 'app.shell', version: range(1) }],
        policy(),
      ),
    ).toThrow(FMRRuntimeError);

    expect(() => plan([one], [{ moduleId: 'app.shell', version: {} as VersionRange }])).toThrow(
      FMRRuntimeError,
    );

    expect(() =>
      plan(
        [one],
        [{ moduleId: 'app.shell', version: range(1) }],
        policy({
          capabilityProviders: [
            {
              capabilityId: 'unused.capability',
              provider: { kind: 'host' },
            },
          ],
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: 'DEPENDENCY_CONFLICT' }));
  });
});
