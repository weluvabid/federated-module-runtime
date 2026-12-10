import { describe, expect, it } from 'vitest';
import {
  compareVersions,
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

describe('semantic versions', () => {
  it('compares release versions and prerelease identifiers using SemVer precedence', () => {
    expect(compareVersions(v(1, 0, 0, ['alpha', 2]), v(1, 0, 0, ['alpha', 10]))).toBe(-1);
    expect(compareVersions(v(1, 0, 0, ['alpha', '10']), v(1, 0, 0, ['alpha', '2']))).toBe(1);
    expect(compareVersions(v(1, 0, 0, ['alpha']), v(1, 0, 0, ['beta']))).toBe(-1);
    expect(compareVersions(v(1, 0, 0, ['rc', 1]), v(1, 0, 0))).toBe(-1);
    expect(compareVersions(v(2), v(1, 99, 99))).toBe(1);
  });

  it('rejects sparse prerelease identifiers during direct comparison', () => {
    const sparsePrerelease = new Array<string | number>(1);

    expect(() => compareVersions(v(1, 0, 0, sparsePrerelease), v(1, 0, 0, ['alpha']))).toThrow(
      FMRRuntimeError,
    );
  });

  it('rejects malformed versions and empty ranges', () => {
    expect(() => validateSemanticVersion(v(1, -1))).toThrow(FMRRuntimeError);
    expect(() => validateSemanticVersion(v(1, 0, 0, ['01']))).toThrow(FMRRuntimeError);
    expect(() =>
      validateVersionRange({
        lower: { version: v(2), inclusive: true },
        upper: { version: v(1), inclusive: true },
      }),
    ).toThrow(FMRRuntimeError);
  });

  it('applies inclusive/exclusive bounds, exclusions and explicit prerelease policy', () => {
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
      satisfiesVersionRange(v(2, 1, 0, ['rc', 1]), { ...range, includePrerelease: true }),
    ).toBe(true);
  });
});
