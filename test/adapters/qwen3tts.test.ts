import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_F5TTS_REF_AUDIO, DEFAULT_F5TTS_REF_TEXT } from '../../src/adapters/tts/f5tts.js';
import {
  DEFAULT_QWEN3TTS_MODEL,
  DEFAULT_QWEN3TTS_PYTHON,
  DEFAULT_QWEN3TTS_REF_AUDIO,
  DEFAULT_QWEN3TTS_REF_TEXT,
  QWEN3TTS_SERVER_SCRIPT,
  launchQwen3ttsServer,
  qwen3tts,
  qwen3ttsConfigSchema,
  qwen3ttsTts,
  type LaunchQwen3ttsServer,
  type Qwen3ttsConfig,
} from '../../src/adapters/tts/qwen3tts.js';
import { runTtsContract } from '../../src/testing/contracts.js';

const config: Qwen3ttsConfig = {
  python: '/venv/bin/python',
  refAudio: '/voces/ref.wav',
  refText: '/voces/ref.txt',
  cleanRefAudio: false,
  model: 'mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16',
  language: 'spanish',
  temperature: 0.7,
};
const wav = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
const allFilesExist = async () => true;

function fakeLaunch() {
  return vi.fn<LaunchQwen3ttsServer>(async () => ({
    url: 'http://127.0.0.1:9000',
    exited: new Promise<void>(() => {}),
    stop: vi.fn(async () => {}),
  }));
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
  const tts = qwen3ttsTts({ ...config, cleanRefAudio }, { launch, fetch: http.fetch, fileExists, cleanVoice });
  return { tts, launch, cleanVoice, requests: http.requests };
}

describe('qwen3ttsTts', () => {
  it('envía el texto a qwen3tts-server y devuelve el WAV', async () => {
    const { tts, launch, requests } = setup();

    const clip = await tts.synthesize('Hola, soy Claude.');

    expect(tts.id).toBe('qwen3tts');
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

  it('sin audio de referencia, falla con CONFIG_INVALID sin cargar el modelo y pide una voz propia', async () => {
    const { tts, launch } = setup({ fileExists: async (path) => path !== config.refAudio });

    await expect(tts.synthesize('hola')).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
      message: expect.stringMatching(/\/voces\/ref\.wav.*permiso.*QWEN3TTS_REF_AUDIO/),
    });
    expect(launch).not.toHaveBeenCalled();
  });

  it('sin transcripción de referencia, falla con CONFIG_INVALID sin cargar el modelo', async () => {
    const { tts, launch } = setup({ fileExists: async (path) => path !== config.refText });

    await expect(tts.warmUp!()).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
      message: expect.stringContaining('QWEN3TTS_REF_TEXT'),
    });
    expect(launch).not.toHaveBeenCalled();
  });

  it('informa del error que devuelve qwen3tts-server', async () => {
    const { tts } = setup({ reply: () => Response.json({ error: 'el modelo no generó audio' }, { status: 500 }) });
    await expect(tts.synthesize('hola')).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: 'qwen3tts-server no pudo generar el audio: el modelo no generó audio',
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

describe('launchQwen3ttsServer', () => {
  it('lanza el script con la referencia, el modelo y los ajustes, y lo registra por su script', async () => {
    const { spawn, spawnFake, child } = fakeServerProcess();
    Object.assign(child, { pid: 4321 });
    const children = { reapOrphans: vi.fn(async () => 0), register: vi.fn(async () => async () => {}) };

    const server = await launchQwen3ttsServer(config, {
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
        QWEN3TTS_SERVER_SCRIPT, '--host', '127.0.0.1', '--port', '8123',
        '--ref-audio', '/voces/ref.wav', '--ref-text', '/voces/ref.txt',
        '--model', 'mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16', '--language', 'spanish', '--temperature', '0.7',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    expect(children.register).toHaveBeenCalledWith({ pid: 4321, signature: ['qwen3tts-server.py', '--port 8123'] });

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
      launchQwen3ttsServer(config, { spawn, fetch: health as unknown as typeof fetch, findPort: async () => 8123, pollMs: 1 }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringContaining('QWEN3TTS_PYTHON'),
    });
  });
});

describe('qwen3ttsConfigSchema', () => {
  it('por defecto usa el 1.7B Base de 8 bits en español y la misma referencia que F5-TTS', () => {
    expect(qwen3ttsConfigSchema.parse({})).toEqual({
      python: DEFAULT_QWEN3TTS_PYTHON,
      refAudio: DEFAULT_QWEN3TTS_REF_AUDIO,
      refText: DEFAULT_QWEN3TTS_REF_TEXT,
      cleanRefAudio: true,
      model: DEFAULT_QWEN3TTS_MODEL,
      language: 'spanish',
      temperature: 0.9,
    });
    expect(DEFAULT_QWEN3TTS_MODEL).toBe('mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit');
    expect(DEFAULT_QWEN3TTS_REF_AUDIO).toBe(DEFAULT_F5TTS_REF_AUDIO);
    expect(DEFAULT_QWEN3TTS_REF_TEXT).toBe(DEFAULT_F5TTS_REF_TEXT);
  });

  it('normaliza el idioma y valida la temperatura', () => {
    expect(qwen3ttsConfigSchema.parse({ language: 'Auto', temperature: '0.5' })).toMatchObject({
      language: 'auto',
      temperature: 0.5,
    });
    expect(qwen3ttsConfigSchema.safeParse({ temperature: '0' }).success).toBe(false);
    expect(qwen3ttsConfigSchema.safeParse({ temperature: '3' }).success).toBe(false);
  });

  it('lee CLAUDOICE_CLEAN_REF_AUDIO como sí o no', () => {
    expect(qwen3ttsConfigSchema.parse({ cleanRefAudio: 'false' }).cleanRefAudio).toBe(false);
    expect(qwen3ttsConfigSchema.parse({ cleanRefAudio: 'true' }).cleanRefAudio).toBe(true);
    const invalid = qwen3ttsConfigSchema.safeParse({ cleanRefAudio: 'quizá' });
    expect(invalid.error?.issues[0]?.message).toBe('CLAUDOICE_CLEAN_REF_AUDIO debe ser true o false');
  });

  it('lee la configuración de las variables QWEN3TTS_*', () => {
    expect(
      qwen3tts.fromEnv({
        QWEN3TTS_PYTHON: '/otro/python',
        QWEN3TTS_REF_AUDIO: '/voz.wav',
        QWEN3TTS_REF_TEXT: '/voz.txt',
        CLAUDOICE_CLEAN_REF_AUDIO: 'false',
        QWEN3TTS_MODEL: 'mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16',
        QWEN3TTS_LANGUAGE: 'auto',
        QWEN3TTS_TEMPERATURE: '0.6',
      }),
    ).toEqual({
      python: '/otro/python',
      refAudio: '/voz.wav',
      refText: '/voz.txt',
      cleanRefAudio: 'false',
      model: 'mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16',
      language: 'auto',
      temperature: '0.6',
    });
  });
});

runTtsContract({
  name: 'qwen3tts (servidor simulado)',
  create: () => setup().tts,
});
