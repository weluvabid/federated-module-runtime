import { describe, expect, it } from 'vitest';
import { RuntimeConcurrencyCoordinator } from '../src/runtime-concurrency.js';

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve: () => resolve() };
}

function coordinator() {
  return new RuntimeConcurrencyCoordinator({
    runtimeId: 'test-runtime',
    createError: (message) => new Error(message),
  });
}

describe('RuntimeConcurrencyCoordinator', () => {
  it('serializes operations for one module while allowing different modules to proceed', async () => {
    const runtime = coordinator();
    const firstEntered = deferred();
    const releaseFirst = deferred();
    const secondEntered = deferred();
    const first = runtime.withModuleLock('module-a', async () => {
      firstEntered.resolve();
      await releaseFirst.promise;
    });

    await firstEntered.promise;
    const second = runtime.withModuleLock('module-a', async () => {
      secondEntered.resolve();
    });
    const independent = runtime.withModuleLock('module-b', async () => undefined);

    await independent;
    let secondStarted = false;

    const secondStartedPromise = secondEntered.promise.then(() => {
      secondStarted = true;
    });

    await Promise.resolve();
    expect(secondStarted).toBe(false);
    releaseFirst.resolve();
    await Promise.all([first, second, secondStartedPromise]);
    expect(secondStarted).toBe(true);
  });

  it('releases a module lock after a rejected operation so later work can proceed', async () => {
    const runtime = coordinator();
    const failure = new Error('operation failed');

    await expect(
      runtime.withModuleLock('module-a', async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);

    await expect(runtime.withModuleLock('module-a', async () => 'recovered')).resolves.toBe(
      'recovered',
    );
  });

  it('waits for all admitted operations and makes leave idempotent', async () => {
    const runtime = coordinator();
    const release = runtime.enterOperation();
    let quiescent = false;

    const quiescence = runtime.waitForQuiescence().then(() => {
      quiescent = true;
    });

    release();
    release();
    await quiescence;
    expect(quiescent).toBe(true);
  });

  it('rejects new work while closing but permits explicit post-close maintenance', () => {
    const runtime = coordinator();

    runtime.beginShutdown();

    expect(() => runtime.enterOperation()).toThrow(/is closing/);
    runtime.completeShutdown();
    expect(() => runtime.enterOperation()).toThrow(/is closed/);
    expect(() => runtime.enterOperation(true)).not.toThrow();
  });
});
