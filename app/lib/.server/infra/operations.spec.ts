import { describe, expect, it, vi } from 'vitest';
import { InfraError } from './errors';
import { doneResult, memoryOperationStore, once } from './operations';

describe('once()', () => {
  it('records the intent before the side effect and returns the saved result afterwards', async () => {
    const store = memoryOperationStore();

    const create = vi.fn(async () => {
      // The intent is already committed while the provider is being called.
      expect(store.records.get('p1\u0000repo')).toEqual({ status: 'intent', result: null });
      return 'org/app';
    });

    expect(await once(store, 'p1', 'repo', create)).toBe('org/app');
    expect(await once(store, 'p1', 'repo', create)).toBe('org/app');
    expect(create).toHaveBeenCalledTimes(1);
    expect(await doneResult(store, 'p1', 'repo')).toBe('org/app');
  });

  it('reconciles an interrupted step instead of creating it again', async () => {
    const store = memoryOperationStore();

    // The worker died after calling the provider but before saving the answer.
    await expect(
      once(store, 'p1', 'project', async () => {
        throw new InfraError('temporary', 'No answer.');
      }),
    ).rejects.toThrow('No answer.');

    const create = vi.fn(async () => 'duplicate');
    const recover = vi.fn(async () => 'proj-1');

    expect(await once(store, 'p1', 'project', create, recover)).toBe('proj-1');
    expect(create).not.toHaveBeenCalled();
    expect(await once(store, 'p1', 'project', create, recover)).toBe('proj-1');
    expect(recover).toHaveBeenCalledTimes(1);
  });

  it('needs a person when an interrupted step cannot be found', async () => {
    const store = memoryOperationStore();
    await store.insertIntent('p1', 'database');

    await expect(once(store, 'p1', 'database', async () => 'new')).rejects.toMatchObject({
      code: 'reconciliation_required',
      retryable: false,
    });
    await expect(
      once(
        store,
        'p1',
        'database',
        async () => 'new',
        async () => null,
      ),
    ).rejects.toMatchObject({
      code: 'reconciliation_required',
    });
  });

  it('forgets the intent when the provider definitively refused, so fixing the cause and retrying works', async () => {
    const store = memoryOperationStore();

    await expect(
      once(store, 'p1', 'repo', async () => {
        throw new InfraError('configuration', 'Token not allowed.');
      }),
    ).rejects.toMatchObject({ code: 'configuration' });

    expect(await store.get('p1', 'repo')).toBeNull();
    expect(await once(store, 'p1', 'repo', async () => 'org/app')).toBe('org/app');
  });

  it('keeps steps of different projects apart and clears a project', async () => {
    const store = memoryOperationStore();
    await once(store, 'p1', 'repo', async () => 'a');
    await once(store, 'p2', 'repo', async () => 'b');
    await store.clear('p1');

    expect(await doneResult(store, 'p1', 'repo')).toBeNull();
    expect(await doneResult(store, 'p2', 'repo')).toBe('b');
  });
});

describe('once() with an authoritative lookup', () => {
  it('runs the step again when an interrupted step left nothing behind', async () => {
    const store = memoryOperationStore();
    await store.insertIntent('p', 'app-service');

    const result = await once(
      store,
      'p',
      'app-service',
      async () => 'svc-1',
      async () => null,
      {
        absentMeansNotCreated: true,
      },
    );

    expect(result).toBe('svc-1');
    expect((await store.get('p', 'app-service'))?.status).toBe('done');
  });

  it('still asks a person when the lookup is not authoritative', async () => {
    const store = memoryOperationStore();
    await store.insertIntent('p', 'x');

    await expect(
      once(
        store,
        'p',
        'x',
        async () => 'v',
        async () => null,
      ),
    ).rejects.toMatchObject({
      code: 'reconciliation_required',
    });
  });
});
