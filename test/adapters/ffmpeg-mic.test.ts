import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { ffmpegMic } from '../../src/adapters/audio/ffmpeg-mic.js';

interface FakeChild extends EventEmitter {
  stdout: PassThrough;
  stderr: PassThrough;
  exitCode: number | null;
  signalCode: string | null;
  kill: ReturnType<typeof vi.fn>;
}

function fakeFfmpeg() {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = vi.fn(() => {
    child.signalCode = 'SIGTERM';
    child.stdout.end();
    setImmediate(() => child.emit('close', null));
    return true;
  });
  const spawnFake = vi.fn(() => child);
  return { child, spawn: spawnFake as unknown as typeof spawn, spawnFake };
}

describe('ffmpegMic', () => {
  it('lanza ffmpeg con avfoundation, mono, 16 kHz y PCM por stdout sin heredar stdio', async () => {
    const { spawn, spawnFake, child } = fakeFfmpeg();
    const iterator = ffmpegMic({ device: ':1' }, { spawn }).frames()[Symbol.asyncIterator]();
    const next = iterator.next();
    child.stdout.write(Buffer.from([0x01, 0x00]));
    await next;
    await iterator.return?.();

    expect(spawnFake).toHaveBeenCalledWith(
      'ffmpeg',
      ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'avfoundation', '-i', ':1',
        '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
  });

  it('convierte bytes little-endian a muestras, arrastrando bytes sueltos entre trozos', async () => {
    const { spawn, child } = fakeFfmpeg();
    const iterator = ffmpegMic({}, { spawn }).frames()[Symbol.asyncIterator]();

    const first = iterator.next();
    child.stdout.write(Buffer.from([0x01]));
    child.stdout.write(Buffer.from([0x00, 0xff, 0xff]));
    expect(Array.from((await first).value as Int16Array)).toEqual([1, -1]);

    await iterator.return?.();
    expect(child.kill).toHaveBeenCalled();
  });

  it('explica cómo instalar ffmpeg si no existe', async () => {
    const { spawn, child } = fakeFfmpeg();
    const iterator = ffmpegMic({}, { spawn }).frames()[Symbol.asyncIterator]();
    const next = iterator.next();
    child.emit('error', Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' }));
    child.stdout.end();

    await expect(next).rejects.toMatchObject({
      code: 'MIC_UNAVAILABLE',
      message: expect.stringContaining('brew install ffmpeg'),
    });
  });

  it('incluye el stderr de ffmpeg si deja de capturar', async () => {
    const { spawn, child } = fakeFfmpeg();
    const iterator = ffmpegMic({}, { spawn }).frames()[Symbol.asyncIterator]();
    const next = iterator.next();
    child.stderr.write('Input/output error');
    setImmediate(() => {
      child.exitCode = 1;
      child.stdout.end();
      child.emit('close', 1);
    });

    await expect(next).rejects.toMatchObject({
      code: 'MIC_UNAVAILABLE',
      message: expect.stringContaining('Input/output error'),
    });
  });

  it('detiene ffmpeg y lanza ABORTED al cancelar', async () => {
    const { spawn, child } = fakeFfmpeg();
    const controller = new AbortController();
    const iterator = ffmpegMic({}, { spawn }).frames({ signal: controller.signal })[Symbol.asyncIterator]();
    const next = iterator.next();
    controller.abort();

    await expect(next).rejects.toMatchObject({ code: 'ABORTED' });
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('lanza ABORTED sin lanzar ffmpeg si ya se canceló', async () => {
    const { spawn, spawnFake } = fakeFfmpeg();
    const controller = new AbortController();
    controller.abort();

    await expect(
      ffmpegMic({}, { spawn }).frames({ signal: controller.signal })[Symbol.asyncIterator]().next(),
    ).rejects.toMatchObject({ code: 'ABORTED' });
    expect(spawnFake).not.toHaveBeenCalled();
  });
});
