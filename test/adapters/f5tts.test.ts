import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_F5TTS_CHECKPOINT,
  DEFAULT_F5TTS_PYTHON,
  DEFAULT_F5TTS_REF_AUDIO,
  DEFAULT_F5TTS_REF_TEXT,
  DEFAULT_F5TTS_VOCAB,
  F5TTS_SERVER_SCRIPT,
  f5ttsConfigSchema,
  f5ttsTts,
  launchF5ttsServer,
  type F5ttsConfig,
  type LaunchF5ttsServer,
} from '../../src/adapters/tts/f5tts.js';
import { runTtsContract } from '../../src/testing/contracts.js';

const config: F5ttsConfig = {
  python: '/venv/bin/python',
  refAudio: '/voces/ref.wav',
  refText: '/voces/ref.txt',
  cleanRefAudio: false,
  model: 'F5TTS_Base',
  checkpoint: 'hf://org/repo/model.safetensors',
  vocab: 'hf://org/repo/vocab.txt',
  speed: 0.9,
  nfeStep: 16,
  seed: 42,
};
const wav = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
const allFilesExist = async () => true;

function fakeLaunch() {
  const launch = vi.fn<LaunchF5ttsServer>(async () => ({
    url: 'http://127.0.0.1:9000',
    exited: new Promise<void>(() => {}),
    stop: vi.fn(async () => {}),
  }));
  return launch;
}

function fakeFetch(reply: () => Response = () => new Response(wav, { headers: { 'Content-Type': 'audio/wav' } })) {
  const requests: { url: string; init?: RequestInit }[] = [];
  const doFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init });
    return reply();
  });
  return { fetch: doFetch as unknown as typeof fetch, requests };
}

function setup({
  reply,
  fileExists = allFilesExist,
  cleanRefAudio = false,
}: { reply?: () => Response; fileExists?: (path: string) => Promise<boolean>; cleanRefAudio?: boolean } = {}) {
  const launch = fakeLaunch();
  const http = fakeFetch(reply);
  const cleanVoice = vi.fn(async (audio: string) => `/cache/limpia-de-${audio.split('/').at(-1)}`);
  const tts = f5ttsTts({ ...config, cleanRefAudio }, { launch, fetch: http.fetch, fileExists, cleanVoice });
  return { tts, launch, cleanVoice, requests: http.requests };
}

describe('f5ttsTts', () => {
  it('envía el texto a f5tts-server y devuelve el WAV', async () => {
    const { tts, launch, requests } = setup();

    const clip = await tts.synthesize('Hola, soy Claude.');

    expect(tts.id).toBe('f5tts');
    expect(clip).toEqual({ data: wav, mimeType: 'audio/wav' });
    expect(launch).toHaveBeenCalledWith(config);
    const [request] = requests;
    expect(request!.url).toBe('http://127.0.0.1:9000/synthesize');
    expect(request!.init?.method).toBe('POST');
    expect(JSON.parse(request!.init?.body as string)).toEqual({ text: 'Hola, soy Claude.' });
  });

  it('carga el modelo una sola vez y lo reutiliza entre frases', async () => {
    const { tts, launch } = setup();

    await tts.warmUp!();
    await tts.synthesize('uno');
    await tts.synthesize('dos');

    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('clona la copia sin ruido del audio de referencia', async () => {
    const { tts, launch, cleanVoice } = setup({ cleanRefAudio: true });

    await tts.warmUp!();

    expect(cleanVoice).toHaveBeenCalledWith('/voces/ref.wav');
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ refAudio: '/cache/limpia-de-ref.wav' }));
  });

  it('con CLAUDOICE_CLEAN_REF_AUDIO=false clona el audio tal cual', async () => {
    const { tts, launch, cleanVoice } = setup({ cleanRefAudio: false });

    await tts.warmUp!();

    expect(cleanVoice).not.toHaveBeenCalled();
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ refAudio: '/voces/ref.wav' }));
  });

  it('falla con CONFIG_INVALID sin arrancar nada si falta el audio de referencia', async () => {
    const { tts, launch } = setup({ fileExists: async (path) => path !== config.refAudio });

    await expect(tts.synthesize('hola')).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
      message: expect.stringMatching(/\/voces\/ref\.wav.*F5TTS_REF_AUDIO/),
    });
    expect(launch).not.toHaveBeenCalled();
  });

  it('falla con CONFIG_INVALID sin arrancar nada si falta la transcripción de referencia', async () => {
    const { tts, launch } = setup({ fileExists: async (path) => path !== config.refText });

    await expect(tts.warmUp!()).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
      message: expect.stringContaining('F5TTS_REF_TEXT'),
    });
    expect(launch).not.toHaveBeenCalled();
  });

  it('informa del error que devuelve f5tts-server', async () => {
    const { tts } = setup({ reply: () => Response.json({ error: 'CUDA out of memory' }, { status: 500 }) });
    await expect(tts.synthesize('hola')).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: 'f5tts-server no pudo generar el audio: CUDA out of memory',
    });
  });

  it('rechaza un audio vacío', async () => {
    const { tts } = setup({ reply: () => new Response(new Uint8Array(0)) });
    await expect(tts.synthesize('hola')).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringContaining('vacío'),
    });
  });
});

interface FakeChild extends EventEmitter {
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
}

function fakeServerProcess() {
  const child = new EventEmitter() as FakeChild;
  child.stderr = new PassThrough();
  child.kill = vi.fn(() => {
    setImmediate(() => child.emit('close', null));
    return true;
  });
  const spawnFake = vi.fn(() => child);
  return { child, spawn: spawnFake as unknown as typeof spawn, spawnFake };
}

describe('launchF5ttsServer', () => {
  it('lanza el script con la referencia, el modelo y los ajustes, y lo registra por su script', async () => {
    const { spawn, spawnFake, child } = fakeServerProcess();
    Object.assign(child, { pid: 4321 });
    const children = { reapOrphans: vi.fn(async () => 0), register: vi.fn(async () => async () => {}) };

    const server = await launchF5ttsServer(config, {
      spawn,
      fetch: (async () => new Response(null, { status: 200 })) as unknown as typeof fetch,
      findPort: async () => 8123,
      pollMs: 1,
      children,
    });

    expect(server.url).toBe('http://127.0.0.1:8123');
    expect(spawnFake).toHaveBeenCalledWith(
      '/venv/bin/python',
      [
        F5TTS_SERVER_SCRIPT, '--host', '127.0.0.1', '--port', '8123',
        '--ref-audio', '/voces/ref.wav', '--ref-text', '/voces/ref.txt',
        '--model', 'F5TTS_Base', '--checkpoint', 'hf://org/repo/model.safetensors', '--vocab', 'hf://org/repo/vocab.txt',
        '--speed', '0.9', '--nfe-step', '16', '--seed', '42',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    expect(children.register).toHaveBeenCalledWith({ pid: 4321, signature: ['f5tts-server.py', '--port 8123'] });

    await server.stop();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('explica cómo crear el entorno si no encuentra Python', async () => {
    const { spawn, child } = fakeServerProcess();
    const health = vi.fn(async () => {
      child.emit('error', Object.assign(new Error('spawn /venv/bin/python ENOENT'), { code: 'ENOENT' }));
      throw new TypeError('fetch failed');
    });

    await expect(
      launchF5ttsServer(config, { spawn, fetch: health as unknown as typeof fetch, findPort: async () => 8123, pollMs: 1 }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringContaining('F5TTS_PYTHON'),
    });
  });
});

describe('f5ttsConfigSchema', () => {
  it('aplica valores por defecto: la voz de src/voices_references y el modelo en español', () => {
    expect(f5ttsConfigSchema.parse({})).toEqual({
      python: DEFAULT_F5TTS_PYTHON,
      refAudio: DEFAULT_F5TTS_REF_AUDIO,
      refText: DEFAULT_F5TTS_REF_TEXT,
      cleanRefAudio: true,
      model: 'F5TTS_Base',
      checkpoint: DEFAULT_F5TTS_CHECKPOINT,
      vocab: DEFAULT_F5TTS_VOCAB,
      speed: 1,
      nfeStep: 16,
      seed: 1234,
    });
    expect(DEFAULT_F5TTS_REF_AUDIO).toMatch(/src\/voices_references\/ref_5s\.wav$/);
    expect(DEFAULT_F5TTS_REF_TEXT).toMatch(/src\/voices_references\/ref_5s\.txt$/);
  });

  it('convierte los números desde texto y rechaza valores inválidos', () => {
    expect(f5ttsConfigSchema.parse({ speed: '0.8', nfeStep: '16', seed: '7' })).toMatchObject({
      speed: 0.8,
      nfeStep: 16,
      seed: 7,
    });
    expect(f5ttsConfigSchema.safeParse({ speed: '0' }).success).toBe(false);
    expect(f5ttsConfigSchema.safeParse({ nfeStep: '2' }).success).toBe(false);
    expect(f5ttsConfigSchema.safeParse({ nfeStep: '16.5' }).success).toBe(false);
    expect(f5ttsConfigSchema.safeParse({ seed: '-1' }).success).toBe(false);
  });
});

runTtsContract({
  name: 'f5tts (servidor simulado)',
  create: () => setup().tts,
});
