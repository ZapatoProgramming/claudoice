import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileSessionLock, readVoiceChannel, type FileLockDeps } from '../../src/adapters/lock/file-lock.js';

let dir: string;
let path: string;
const alive = new Set<number>();

const lockAs = (label: string, pid: number, extra: FileLockDeps = {}) =>
  fileSessionLock({ path, label }, { id: `id-${label}`, pid, now: () => 5_000, isAlive: (p) => alive.has(p), ...extra });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'claudoice-lock-'));
  path = join(dir, 'nested', 'voice.lock');
  alive.clear();
  alive.add(101).add(202);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('canal anunciado en la reserva', () => {
  const lockWithChannel = (label: string, pid: number) =>
    fileSessionLock(
      { path, label, channel: `/tmp/${pid}.sock` },
      { id: `id-${label}`, pid, now: () => 5_000, isAlive: (p) => alive.has(p) },
    );

  it('el registro incluye el canal', async () => {
    await lockWithChannel('A', 101).acquire();
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      id: 'id-A',
      pid: 101,
      label: 'A',
      since: 5_000,
      channel: '/tmp/101.sock',
    });
  });

  it('readVoiceChannel devuelve el canal del dueño vivo', async () => {
    await lockWithChannel('A', 101).acquire();
    await expect(readVoiceChannel(path, (p) => alive.has(p))).resolves.toBe('/tmp/101.sock');
  });

  it('readVoiceChannel no devuelve nada sin reserva, sin canal o con el dueño muerto', async () => {
    await expect(readVoiceChannel(path, (p) => alive.has(p))).resolves.toBeUndefined();
    await lockAs('A', 101).acquire();
    await expect(readVoiceChannel(path, (p) => alive.has(p))).resolves.toBeUndefined();
    await lockAs('A', 101).release();
    await lockWithChannel('B', 202).acquire();
    alive.delete(202);
    await expect(readVoiceChannel(path, (p) => alive.has(p))).resolves.toBeUndefined();
  });

  it('una reserva con canal sigue siendo válida para los demás', async () => {
    await lockWithChannel('A', 101).acquire();
    await expect(lockAs('B', 202).owner()).resolves.toEqual({ id: 'id-A', label: 'A', since: 5_000 });
  });
});

describe('fileSessionLock', () => {
  it('crea la reserva con id, pid, etiqueta y hora, creando la carpeta si falta', async () => {
    await expect(lockAs('A', 101).acquire()).resolves.toEqual({ status: 'acquired' });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ id: 'id-A', pid: 101, label: 'A', since: 5_000 });
  });

  it('es idempotente para su dueño', async () => {
    const a = lockAs('A', 101);
    await a.acquire();
    await expect(a.acquire()).resolves.toEqual({ status: 'acquired' });
    expect(await a.isMine()).toBe(true);
  });

  it('informa de ocupado si otro proceso vivo la tiene', async () => {
    await lockAs('A', 101).acquire();
    const b = lockAs('B', 202);

    await expect(b.acquire()).resolves.toEqual({ status: 'busy', owner: { id: 'id-A', label: 'A', since: 5_000 } });
    expect(await b.isMine()).toBe(false);
  });

  it('permite quitársela con takeover y el dueño anterior deja de tenerla', async () => {
    const a = lockAs('A', 101);
    const b = lockAs('B', 202);
    await a.acquire();

    await expect(b.acquire({ takeover: true })).resolves.toEqual({
      status: 'acquired',
      previous: { id: 'id-A', label: 'A', since: 5_000 },
    });
    expect(await a.isMine()).toBe(false);
    expect(await b.isMine()).toBe(true);
    expect((await a.owner())?.label).toBe('B');
    expect(existsSync(`${path}.id-B.tmp`)).toBe(false);
  });

  it('toma sin preguntar una reserva de un proceso que ya no existe', async () => {
    await lockAs('A', 101).acquire();
    alive.delete(101);
    const b = lockAs('B', 202);

    expect(await b.owner()).toBeNull();
    await expect(b.acquire()).resolves.toEqual({ status: 'acquired' });
  });

  it('trata una reserva corrupta como libre', async () => {
    await lockAs('A', 101).acquire();
    await writeFile(path, '{no es json');

    await expect(lockAs('B', 202).acquire()).resolves.toEqual({ status: 'acquired' });
  });

  it('release solo borra la reserva propia', async () => {
    const a = lockAs('A', 101);
    const b = lockAs('B', 202);
    await a.acquire();

    await b.release();
    expect(existsSync(path)).toBe(true);

    await a.release();
    expect(existsSync(path)).toBe(false);
  });

  it('releaseSync solo borra la reserva propia y no falla si no hay reserva', async () => {
    const a = lockAs('A', 101);
    const b = lockAs('B', 202);
    expect(() => a.releaseSync()).not.toThrow();

    await a.acquire();
    b.releaseSync();
    expect(existsSync(path)).toBe(true);

    a.releaseSync();
    expect(existsSync(path)).toBe(false);
  });

  it('usa el pid real para detectar procesos vivos por defecto', async () => {
    const a = fileSessionLock({ path, label: 'A' }, { id: 'real-a' });
    const b = fileSessionLock({ path, label: 'B' }, { id: 'real-b' });
    await a.acquire();

    // Este mismo proceso está vivo, así que b la ve ocupada.
    await expect(b.acquire()).resolves.toMatchObject({ status: 'busy', owner: { label: 'A' } });
  });
});
