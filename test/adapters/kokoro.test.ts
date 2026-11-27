import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_KOKORO_PYTHON,
  KOKORO_SERVER_SCRIPT,
  kokoroConfigSchema,
  kokoroTts,
  launchKokoroServer,
  type KokoroConfig,
  type LaunchKokoroServer,
} from '../../src/adapters/tts/kokoro.js';
import { VoiceError } from '../../src/core/errors.js';
import { runTtsContract } from '../../src/testing/contracts.js';

const config: KokoroConfig = { python: '/venv/bin/python', langCode: 'e', voice: 'em_santa', speed: 0.8 };
const wav = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);

/** kokoro-server simulado: cuenta arranques y paradas, y puede morir a voluntad. */
function fakeLaunch() {
  const servers: { url: string; exited: Promise<void>; stop: ReturnType<typeof vi.fn>; crash: () => void }[] = [];
  const launch = vi.fn<LaunchKokoroServer>(async () => {
    let exit!: () => void;
    const exited = new Promise<void>((resolve) => {
      exit = resolve;
    });
    const server = {
      url: `http://127.0.0.1:${9000 + servers.length}`,
      exited,
      stop: vi.fn(async () => exit()),
      crash: () => exit(),
    };
    servers.push(server);
    return server;
  });
  return { launch, servers };
}

function fakeFetch(reply: () => Response = () => new Response(wav, { headers: { 'Content-Type': 'audio/wav' } })) {
  const requests: { url: string; init?: RequestInit }[] = [];
  const doFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init });
    return reply();
  });
  return { fetch: doFetch as unknown as typeof fetch, requests };
}

function setup(reply?: () => Response) {
  const { launch, servers } = fakeLaunch();
  const http = fakeFetch(reply);
  const tts = kokoroTts(config, { launch, fetch: http.fetch });
  return { tts, launch, servers, requests: http.requests };
}

/** fetch que solo termina si se aborta su señal. */
const hangingFetch = (async (_input: string | URL | Request, init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
  })) as typeof fetch;

const nextTick = () => new Promise((resolve) => setImmediate(resolve));

describe('kokoroTts', () => {
  it('envía el texto a kokoro-server y devuelve el WAV', async () => {
    const { tts, launch, requests } = setup();

    const clip = await tts.synthesize('Hola, soy Claude.');

    expect(clip.mimeType).toBe('audio/wav');
    expect(clip.data).toEqual(wav);
    expect(launch).toHaveBeenCalledWith(config);
    const [request] = requests;
    expect(request!.url).toBe('http://127.0.0.1:9000/synthesize');
    expect(request!.init?.method).toBe('POST');
    expect(JSON.parse(request!.init?.body as string)).toEqual({ text: 'Hola, soy Claude.' });
  });

  it('carga el modelo una sola vez y lo reutiliza entre frases', async () => {
    const { tts, launch, requests } = setup();

    await tts.synthesize('uno');
    await tts.synthesize('dos');
    await tts.synthesize('tres');

    expect(launch).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(3);
  });

  it('warmUp arranca el servidor antes de la primera frase', async () => {
    const { tts, launch } = setup();

    await tts.warmUp!();
    expect(launch).toHaveBeenCalledTimes(1);

    await tts.synthesize('hola');
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('release detiene el servidor y el siguiente uso lo vuelve a arrancar', async () => {
    const { tts, launch, servers, requests } = setup();
    await tts.synthesize('hola');

    await tts.release!();
    expect(servers[0]!.stop).toHaveBeenCalledTimes(1);

    await tts.synthesize('hola');
    expect(launch).toHaveBeenCalledTimes(2);
    expect(requests[1]!.url).toBe('http://127.0.0.1:9001/synthesize');
  });

  it('release sin servidor arrancado no hace nada', async () => {
    const { tts, launch } = setup();
    await expect(tts.release!()).resolves.toBeUndefined();
    expect(launch).not.toHaveBeenCalled();
  });

  it('relanza el servidor si el proceso murió', async () => {
    const { tts, launch, servers } = setup();
    await tts.synthesize('hola');

    servers[0]!.crash();
    await nextTick();

    await expect(tts.synthesize('hola')).resolves.toMatchObject({ mimeType: 'audio/wav' });
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('si no llega a arrancar, informa del error y el siguiente uso lo reintenta', async () => {
    const { tts, launch } = setup();
    launch.mockRejectedValueOnce(new VoiceError('PROVIDER_FAILED', 'no arranca'));

    await expect(tts.synthesize('hola')).rejects.toMatchObject({ code: 'PROVIDER_FAILED', message: 'no arranca' });
    await expect(tts.synthesize('hola')).resolves.toMatchObject({ mimeType: 'audio/wav' });
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('cancelar mientras carga el modelo lanza ABORTED sin detener el servidor', async () => {
    const { launch, servers } = fakeLaunch();
    let finishLoading!: () => void;
    const slowLaunch = vi.fn<LaunchKokoroServer>(async (launchConfig) => {
      await new Promise<void>((resolve) => {
        finishLoading = resolve;
      });
      return launch(launchConfig);
    });
    const tts = kokoroTts(config, { launch: slowLaunch, fetch: fakeFetch().fetch });
    const controller = new AbortController();

    const pending = tts.synthesize('hola', { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });

    finishLoading();
    await expect(tts.synthesize('hola')).resolves.toMatchObject({ mimeType: 'audio/wav' });
    expect(slowLaunch).toHaveBeenCalledTimes(1);
    expect(servers[0]!.stop).not.toHaveBeenCalled();
  });

  it('si kokoro-server no responde a tiempo, falla y lo relanza en la siguiente frase', async () => {
    const { launch, servers } = fakeLaunch();
    let calls = 0;
    const doFetch = (async (input: string | URL | Request, init?: RequestInit) =>
      ++calls > 1 ? new Response(wav) : hangingFetch(input, init)) as typeof fetch;
    const tts = kokoroTts(config, { launch, fetch: doFetch, synthesisTimeoutMs: 20 });

    await expect(tts.synthesize('hola')).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringContaining('no respondió'),
    });
    expect(servers[0]!.stop).toHaveBeenCalledTimes(1);

    await expect(tts.synthesize('hola')).resolves.toMatchObject({ mimeType: 'audio/wav' });
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('cancelar durante la síntesis no reinicia el servidor', async () => {
    const { launch, servers } = fakeLaunch();
    const tts = kokoroTts(config, { launch, fetch: hangingFetch });
    const controller = new AbortController();

    const pending = tts.synthesize('hola', { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);

    await expect(pending).rejects.toBeDefined();
    expect(servers[0]!.stop).not.toHaveBeenCalled();
  });

  it('informa del error que devuelve kokoro-server', async () => {
    const { tts } = setup(() => Response.json({ error: "voices/em_nadie.pt not found" }, { status: 500 }));
    await expect(tts.synthesize('hola')).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringContaining('em_nadie.pt not found'),
    });
  });

  it('usa el código HTTP si el error no trae cuerpo JSON', async () => {
    const { tts } = setup(() => new Response('boom', { status: 502 }));
    await expect(tts.synthesize('hola')).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringContaining('respuesta HTTP 502'),
    });
  });

  it('rechaza un audio vacío', async () => {
    const { tts } = setup(() => new Response(new Uint8Array(0)));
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

describe('launchKokoroServer', () => {
  it('lanza el script con el Python configurado, la voz y la velocidad, y lo registra por su script', async () => {
    const { spawn, spawnFake, child } = fakeServerProcess();
    Object.assign(child, { pid: 4321 });
    const unregister = vi.fn(async () => {});
    const children = { reapOrphans: vi.fn(async () => 0), register: vi.fn(async () => unregister) };

    const server = await launchKokoroServer(config, {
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
        KOKORO_SERVER_SCRIPT, '--host', '127.0.0.1', '--port', '8123',
        '--lang', 'e', '--voice', 'em_santa', '--speed', '0.8',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    expect(children.register).toHaveBeenCalledWith({ pid: 4321, signature: ['kokoro-server.py', '--port 8123'] });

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
      launchKokoroServer(config, { spawn, fetch: health as unknown as typeof fetch, findPort: async () => 8123, pollMs: 1 }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringContaining('KOKORO_PYTHON'),
    });
  });

  it('incluye el stderr de Python si el servidor se cierra al arrancar', async () => {
    const { spawn, child } = fakeServerProcess();
    const health = vi.fn(async (): Promise<Response> => {
      child.stderr.write("ModuleNotFoundError: No module named 'kokoro'");
      setImmediate(() => child.emit('close', 1));
      throw new TypeError('fetch failed');
    });

    await expect(
      launchKokoroServer(config, { spawn, fetch: health as unknown as typeof fetch, findPort: async () => 8123, pollMs: 5 }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringMatching(/kokoro-server se cerró al arrancar.*No module named 'kokoro'/),
    });
  });
});

describe('kokoroConfigSchema', () => {
  it('aplica valores por defecto', () => {
    expect(kokoroConfigSchema.parse({})).toEqual({
      python: DEFAULT_KOKORO_PYTHON,
      langCode: 'e',
      voice: 'em_santa',
      speed: 1,
    });
  });

  it('deduce el idioma de la voz salvo que se indique', () => {
    expect(kokoroConfigSchema.parse({ voice: 'af_heart' }).langCode).toBe('a');
    expect(kokoroConfigSchema.parse({ voice: 'bf_emma' }).langCode).toBe('b');
    expect(kokoroConfigSchema.parse({ voice: 'af_heart', langCode: 'e' }).langCode).toBe('e');
  });

  it('convierte la velocidad desde texto y rechaza valores inválidos', () => {
    expect(kokoroConfigSchema.parse({ speed: '0.8' }).speed).toBe(0.8);
    expect(kokoroConfigSchema.safeParse({ speed: 'rápido' }).success).toBe(false);
    expect(kokoroConfigSchema.safeParse({ speed: '0' }).success).toBe(false);
  });
});

runTtsContract({
  name: 'kokoro (servidor simulado)',
  create: () => setup().tts,
});
