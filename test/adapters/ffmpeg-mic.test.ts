import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MIC_DEVICE,
  avfoundationAudioDevice,
  describeMicInput,
  ffmpegMic,
  listAvfoundationInputs,
} from '../../src/adapters/audio/ffmpeg-mic.js';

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

const DEVICE_LISTING = [
  '[AVFoundation indev @ 0x14f704080] AVFoundation video devices:',
  '[AVFoundation indev @ 0x14f704080] [0] Cámara de la MacBook Air',
  '[AVFoundation indev @ 0x14f704080] [1] Capture screen 0',
  '[AVFoundation indev @ 0x14f704080] AVFoundation audio devices:',
  '[AVFoundation indev @ 0x14f704080] [0] Microsoft Teams Audio',
  '[AVFoundation indev @ 0x14f704080] [1] Micrófono de MacBook Air',
  '[in#0 @ 0x14f704000] Error opening input: Input/output error',
  '',
].join('\n');

/** La lista sale por stderr y ffmpeg termina con error: no hay entrada que abrir. */
function listingRun(stderr = DEVICE_LISTING, code = 1) {
  const { spawn, spawnFake, child } = fakeFfmpeg();
  setImmediate(() => {
    child.stderr.write(stderr);
    child.stderr.end();
    child.stdout.end();
    child.exitCode = code;
    child.emit('close', code);
  });
  return { spawn, spawnFake };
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

  it('graba del dispositivo por defecto del sistema si no se configura otro', async () => {
    const { spawn, spawnFake, child } = fakeFfmpeg();
    const iterator = ffmpegMic({}, { spawn }).frames()[Symbol.asyncIterator]();
    const next = iterator.next();
    child.stdout.write(Buffer.from([0x01, 0x00]));
    await next;
    await iterator.return?.();

    expect(DEFAULT_MIC_DEVICE).toBe(':default');
    expect(spawnFake).toHaveBeenCalledWith(
      'ffmpeg',
      ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'avfoundation', '-i', ':default',
        '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
  });

  it('con una función, consulta el dispositivo al abrir el micrófono, no al crearlo', async () => {
    const { spawn, spawnFake, child } = fakeFfmpeg();
    let device = avfoundationAudioDevice('AirPods');
    const mic = ffmpegMic({ device: () => device }, { spawn });
    device = avfoundationAudioDevice('Micrófono del MacBook Air');

    const iterator = mic.frames()[Symbol.asyncIterator]();
    const next = iterator.next();
    child.stdout.write(Buffer.from([0x01, 0x00]));
    await next;
    await iterator.return?.();

    expect(spawnFake).toHaveBeenCalledWith(
      'ffmpeg',
      ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'avfoundation', '-i', ':Micrófono del MacBook Air',
        '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
  });

  it('si deja de llegar audio, detiene ffmpeg y avisa de que el micrófono puede haberse desconectado', async () => {
    const { spawn, child } = fakeFfmpeg();
    const iterator = ffmpegMic({ device: ':AirPods', stallMs: 20 }, { spawn }).frames()[Symbol.asyncIterator]();
    const first = iterator.next();
    child.stdout.write(Buffer.from([0x01, 0x00]));
    await first;

    await expect(iterator.next()).rejects.toMatchObject({
      code: 'MIC_UNAVAILABLE',
      message: expect.stringMatching(/":AirPods" dejó de enviar audio/),
    });
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('no da el micrófono por perdido antes del primer audio: el permiso de micrófono puede tardar', async () => {
    const { spawn, child } = fakeFfmpeg();
    const iterator = ffmpegMic({ stallMs: 10 }, { spawn }).frames()[Symbol.asyncIterator]();
    const next = iterator.next();
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(child.kill).not.toHaveBeenCalled();
    child.stdout.write(Buffer.from([0x01, 0x00]));
    await next;
    await iterator.return?.();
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

describe('listAvfoundationInputs', () => {
  it('devuelve solo los dispositivos de audio, con su índice y su nombre', async () => {
    const { spawn, spawnFake } = listingRun();

    await expect(listAvfoundationInputs({}, { spawn })).resolves.toEqual([
      { index: 0, name: 'Microsoft Teams Audio' },
      { index: 1, name: 'Micrófono de MacBook Air' },
    ]);
    expect(spawnFake).toHaveBeenCalledWith(
      'ffmpeg',
      ['-hide_banner', '-nostdin', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
  });

  it('devuelve una lista vacía si ffmpeg no imprime la sección de audio', async () => {
    const { spawn } = listingRun('[AVFoundation indev @ 0x1] AVFoundation video devices:\n');
    await expect(listAvfoundationInputs({}, { spawn })).resolves.toEqual([]);
  });

  it('devuelve una lista vacía si ffmpeg no existe, en vez de fallar', async () => {
    const child = new EventEmitter() as FakeChild;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.exitCode = null;
    child.signalCode = null;
    child.kill = vi.fn();
    const spawnEnoent = vi.fn(() => {
      setImmediate(() => child.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' })));
      return child;
    }) as unknown as typeof spawn;

    await expect(listAvfoundationInputs({}, { spawn: spawnEnoent })).resolves.toEqual([]);
  });
});

describe('describeMicInput', () => {
  it('nombra el dispositivo configurado y lista las entradas detectadas', async () => {
    const { spawn } = listingRun();
    const detail = await describeMicInput(':default', {}, { spawn });

    expect(detail).toContain(':default');
    expect(detail).toContain('[0] Microsoft Teams Audio');
    expect(detail).toContain('[1] Micrófono de MacBook Air');
  });

  it('describe el dispositivo aunque no pueda listar las entradas', async () => {
    const { spawn } = listingRun('', 1);
    await expect(describeMicInput(':1', {}, { spawn })).resolves.toContain(':1');
  });
});
