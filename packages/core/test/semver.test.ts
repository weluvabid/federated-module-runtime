import { describe, expect, it } from 'vitest';
import {
  satisfiesVersionRange,
  validateSemanticVersion,
  validateVersionRange,
} from '../src/semver.js';
import { FMRRuntimeError } from '../src/errors.js';

const v = (major: number, minor = 0, patch = 0, prerelease?: readonly (string | number)[]) => ({
  major,
  minor,
  patch,
  ...(prerelease === undefined ? {} : { prerelease }),
});

describe('FMR structured SemVer contract adapter', () => {
  it('rejects malformed structured versions and ranges before delegating to node-semver', () => {
    expect(() => validateSemanticVersion(v(1, -1))).toThrow(FMRRuntimeError);
    expect(() => validateSemanticVersion(v(1, 0, 0, ['01']))).toThrow(FMRRuntimeError);
    expect(() => validateSemanticVersion({ major: 1, minor: 0, patch: 0, extra: true })).toThrow(
      FMRRuntimeError,
    );
    expect(() =>
      validateSemanticVersion({
        major: 1,
        minor: 0,
        patch: 0,
        prerelease: new Array(1),
      }),
    ).toThrow(FMRRuntimeError);
    expect(() =>
      validateVersionRange({
        lower: { version: v(2), inclusive: true },
        upper: { version: v(1), inclusive: true },
      }),
    ).toThrow(FMRRuntimeError);
  });

  it('maps structured inclusive/exclusive bounds, exclusions and prerelease policy', () => {
    const range = {
      lower: { version: v(1), inclusive: true },
      upper: { version: v(3), inclusive: false },
      excluded: [v(2)],
    };

    expect(satisfiesVersionRange(v(1, 5), range)).toBe(true);
    expect(satisfiesVersionRange(v(2), range)).toBe(false);
    expect(satisfiesVersionRange(v(3), range)).toBe(false);
    expect(satisfiesVersionRange(v(2, 1, 0, ['rc', 1]), range)).toBe(false);
    expect(
      satisfiesVersionRange(v(2, 1, 0, ['rc', 1]), {
        ...range,
        includePrerelease: true,
      }),
    ).toBe(true);
  });

  it('does not treat an exact prerelease exclusion as a release exclusion', () => {
    const range = { excluded: [v(1, 2, 3, ['rc', 1])], includePrerelease: true };

    expect(satisfiesVersionRange(v(1, 2, 3, ['rc', 1]), range)).toBe(false);
    expect(satisfiesVersionRange(v(1, 2, 3), range)).toBe(true);
  });
  it('rejects non-standard prerelease and exclusion arrays without invoking accessors', () => {
    const prereleaseWithExtraProperty = ['rc'] as string[] & { extra?: string };

    prereleaseWithExtraProperty.extra = 'ignored';

    expect(() => validateSemanticVersion(v(1, 0, 0, prereleaseWithExtraProperty))).toThrow(
      FMRRuntimeError,
    );

    const prereleaseWithGetter: unknown[] = [];

    Object.defineProperty(prereleaseWithGetter, '0', {
      enumerable: true,
      get() {
        throw new Error('must not execute');
      },
    });
    prereleaseWithGetter.length = 1;

    expect(() =>
      validateSemanticVersion({
        major: 1,
        minor: 0,
        patch: 0,
        prerelease: prereleaseWithGetter,
      }),
    ).toThrow(FMRRuntimeError);

    const excluded = [v(2)] as ReturnType<typeof v>[] & { extra?: boolean };

    excluded.extra = true;

    expect(() => validateVersionRange({ excluded })).toThrow(FMRRuntimeError);
  });

  it('normalizes hostile proxy inspection failures into structured validation errors', () => {
    const hostileVersion = new Proxy(
      { major: 1, minor: 0, patch: 0 },
      {
        ownKeys() {
          throw new Error('inspection failed');
        },
      },
    );

    expect(() => validateSemanticVersion(hostileVersion)).toThrow(
      expect.objectContaining({ code: 'INVALID_VERSION' }),
    );

    const hostileRange = new Proxy(
      { lower: { version: v(1), inclusive: true } },
      {
        getPrototypeOf() {
          throw new Error('inspection failed');
        },
      },
    );

    expect(() => validateVersionRange(hostileRange)).toThrow(
      expect.objectContaining({ code: 'INVALID_VERSION_RANGE' }),
    );
  });

  it('validates descriptor snapshots rather than invoking proxy get traps', () => {
    const version = new Proxy(
      { major: 1, minor: 2, patch: 3 },
      {
        get() {
          throw new Error('get trap must not execute');
        },
      },
    );

    expect(() => validateSemanticVersion(version)).not.toThrow();
  });
});
