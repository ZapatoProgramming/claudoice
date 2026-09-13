import { describe, expect, it } from 'vitest';
import { createMemoryLockHub } from '../../src/core/memory-lock.js';

describe('createMemoryLockHub', () => {
  it('da la voz al primero y deja ocupados a los demás', async () => {
    const hub = createMemoryLockHub(() => 1_000);
    const a = hub.lockFor('A');
    const b = hub.lockFor('B');

    await expect(a.acquire()).resolves.toEqual({ status: 'acquired' });
    await expect(a.acquire()).resolves.toEqual({ status: 'acquired' });
    await expect(b.acquire()).resolves.toMatchObject({ status: 'busy', owner: { label: 'A', since: 1_000 } });
    expect(await a.isMine()).toBe(true);
    expect(await b.isMine()).toBe(false);
  });

  it('permite quitarle la voz a otro con takeover', async () => {
    const hub = createMemoryLockHub();
    const a = hub.lockFor('A');
    const b = hub.lockFor('B');
    await a.acquire();

    await expect(b.acquire({ takeover: true })).resolves.toMatchObject({ status: 'acquired', previous: { label: 'A' } });
    expect(await a.isMine()).toBe(false);
    expect((await a.owner())?.label).toBe('B');
  });

  it('solo libera el dueño', async () => {
    const hub = createMemoryLockHub();
    const a = hub.lockFor('A');
    const b = hub.lockFor('B');
    await a.acquire();

    await b.release();
    expect(await a.isMine()).toBe(true);

    await a.release();
    expect(await a.owner()).toBeNull();
    await expect(b.acquire()).resolves.toEqual({ status: 'acquired' });
  });
});
