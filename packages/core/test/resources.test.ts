import { describe, expect, it, vi } from 'vitest';
import type { ResourceCleanupContext } from '@federated-module-runtime/contracts';
import { ModuleResourceScope } from '../src/resources.js';

const context: ResourceCleanupContext = {
  moduleId: 'app.shell',
  instanceId: 'instance-1',
  generation: 1,
  signal: new AbortController().signal,
};

describe('ModuleResourceScope', () => {
  it('disposes resources in reverse registration order and is idempotent', async () => {
    const scope = new ModuleResourceScope();
    const order: number[] = [];

    scope.add(() => {
      order.push(1);
    });
    scope.add(async () => {
      order.push(2);
    });
    scope.add(() => {
      order.push(3);
    });

    const first = scope.dispose(context);
    const second = scope.dispose(context);

    expect(second).toBe(first);
    await expect(first).resolves.toEqual({ attempted: 3, disposed: 3, failures: [] });
    expect(order).toEqual([3, 2, 1]);
    expect(scope.disposed).toBe(true);
  });

  it('continues cleanup after failures and reports each resource independently', async () => {
    const scope = new ModuleResourceScope();
    const later = vi.fn();

    scope.add(later);
    scope.add(() => {
      throw new Error('cleanup failed');
    });

    const report = await scope.dispose(context);

    expect(later).toHaveBeenCalledOnce();
    expect(report.attempted).toBe(2);
    expect(report.disposed).toBe(1);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]?.error.code).toBe('DISPOSAL_FAILED');
  });

  it('disposes child scopes as part of parent reverse-order cleanup', async () => {
    const parent = new ModuleResourceScope();
    const order: string[] = [];

    parent.add(() => {
      order.push('parent-before-child');
    });
    const child = parent.child();

    child.add(() => {
      order.push('child-first');
    });
    child.add(() => {
      order.push('child-second');
    });
    parent.add(() => {
      order.push('parent-after-child');
    });

    const report = await parent.dispose(context);

    expect(report.failures).toHaveLength(0);
    expect(order).toEqual([
      'parent-after-child',
      'child-second',
      'child-first',
      'parent-before-child',
    ]);
    expect(child.disposed).toBe(true);
  });

  it('rejects new resources and child scopes after disposal begins', async () => {
    const scope = new ModuleResourceScope();

    await scope.dispose(context);

    expect(() => scope.add(() => undefined)).toThrowError(
      expect.objectContaining({ code: 'RESOURCE_SCOPE_DISPOSED' }),
    );
    expect(() => scope.child()).toThrowError(
      expect.objectContaining({ code: 'RESOURCE_SCOPE_DISPOSED' }),
    );
  });
});
