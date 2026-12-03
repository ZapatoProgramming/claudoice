import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProcessFailedError, type RunProcess } from '../../src/adapters/shared/process.js';
import { CLEANUP_FILTER, DENOISE_MODEL, cleanVoiceReference } from '../../src/adapters/shared/voice-cleanup.js';
import { encodeWav } from '../../src/core/wav.js';
import { roomNoise } from '../helpers/pcm.js';

let dir: string;
let source: string;
let cacheDir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'claudoice-voice-cleanup-'));
  source = join(dir, 'mi_voz.wav');
  cacheDir = join(dir, 'cache');
  await writeFile(source, 'voz con ruido');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** ffmpeg falso: escribe en el archivo de salida (el último argumento). */
function fakeFfmpeg(output = 'voz limpia') {
  return vi.fn<RunProcess>(async (_command, args) => {
    await writeFile(args.at(-1)!, output);
    return { stdout: '', stderr: '' };
  });
}

describe('cleanVoiceReference', () => {
  it('limpia el audio con ffmpeg en la carpeta del modelo de RNNoise y devuelve la copia, sin tocar el original', async () => {
    const run = fakeFfmpeg();

    const cleaned = await cleanVoiceReference(source, { run, cacheDir });

    expect(dirname(cleaned)).toBe(cacheDir);
    expect(await readFile(cleaned, 'utf8')).toBe('voz limpia');
    expect(await readFile(source, 'utf8')).toBe('voz con ruido');
    const [command, args, options] = run.mock.calls[0]!;
    expect(command).toBe('ffmpeg');
    expect(args).toEqual(expect.arrayContaining(['-i', source, '-af', CLEANUP_FILTER, '-ac', '1', '-ar', '24000']));
    expect(options?.cwd).toBe(dirname(DENOISE_MODEL));
  });

  it('reutiliza la copia limpia mientras el original no cambie', async () => {
    const run = fakeFfmpeg();

    const first = await cleanVoiceReference(source, { run, cacheDir });
    const second = await cleanVoiceReference(source, { run, cacheDir });

    expect(second).toBe(first);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('si el original cambia, genera otra copia', async () => {
    const run = fakeFfmpeg();

    const first = await cleanVoiceReference(source, { run, cacheDir });
    await writeFile(source, 'otra grabación');
    const second = await cleanVoiceReference(source, { run, cacheDir });

    expect(second).not.toBe(first);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('si ffmpeg falla, no deja copias a medias y dice cómo usar el audio tal cual', async () => {
    const run = vi.fn<RunProcess>(async (_command, args) => {
      await writeFile(args.at(-1)!, 'a medias');
      throw new ProcessFailedError('ffmpeg', 1, 'Invalid data found when processing input');
    });

    await expect(cleanVoiceReference(source, { run, cacheDir })).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
      message: expect.stringMatching(/Invalid data.*CLAUDOICE_CLEAN_REF_AUDIO=false/),
    });
    expect(await readdir(cacheDir)).toEqual([]);
  });

  it('sin ffmpeg, pide instalarlo', async () => {
    const run = vi.fn<RunProcess>(async () => {
      throw new ProcessFailedError('ffmpeg', null, '', true);
    });

    await expect(cleanVoiceReference(source, { run, cacheDir })).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringContaining('ffmpeg'),
    });
  });

  const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

  it.skipIf(!hasFfmpeg)('con ffmpeg de verdad, quita el ruido y deja un WAV mono de 24 kHz', async () => {
    const noise = roomNoise(2_000, 3_000);
    await writeFile(source, encodeWav(noise).data);

    const cleaned = await cleanVoiceReference(source, { cacheDir });

    const wav = await readFile(cleaned);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt32LE(24)).toBe(24_000);
    // ffmpeg puede añadir otros bloques antes de los datos.
    const dataStart = wav.indexOf('data') + 8;
    const samples = new Int16Array(wav.buffer.slice(wav.byteOffset + dataStart, wav.byteOffset + wav.length));
    expect(rms(samples)).toBeLessThan(rms(noise) / 4);
  });
});

function rms(samples: Int16Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}
