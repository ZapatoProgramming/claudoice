import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_WHISPER_MODEL,
  DEFAULT_WHISPER_VAD_MODEL,
  launchWhisperServer,
  whisperCppConfigSchema,
  whisperCppStt,
  type LaunchWhisperServer,
  type WhisperCppConfig,
} from '../../src/adapters/stt/whisper-cpp.js';
import { VoiceError } from '../../src/core/errors.js';
import { encodeWav } from '../../src/core/wav.js';
import { runSttContract } from '../../src/testing/contracts.js';

const config: WhisperCppConfig = { binary: 'whisper-server', model: '/models/ggml-test.bin' };
const clip = encodeWav(Int16Array.from([1, 2, 3, 4]));
const modelExists = async () => true;

/** whisper-server simulado: cuenta arranques y paradas, y puede morir a voluntad. */
function fakeLaunch() {
  const servers: { url: string; exited: Promise<void>; stop: ReturnType<typeof vi.fn>; crash: () => void }[] = [];
  const launch = vi.fn<LaunchWhisperServer>(async () => {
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

function fakeFetch(reply: () => Response = () => Response.json({ text: ' hola\n  mundo \n' })) {
  const requests: { url: string; form: FormData }[] = [];
  const doFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), form: init?.body as FormData });
    return reply();
  });
  return { fetch: doFetch as unknown as typeof fetch, requests };
}

function setup(overrides: Partial<WhisperCppConfig> = {}, reply?: () => Response) {
  const { launch, servers } = fakeLaunch();
  const http = fakeFetch(reply);
  const stt = whisperCppStt({ ...config, ...overrides }, { launch, fetch: http.fetch, fileExists: modelExists });
  return { stt, launch, servers, requests: http.requests };
}

const nextTick = () => new Promise((resolve) => setImmediate(resolve));

describe('whisperCppStt', () => {
  it('envía el WAV a whisper-server con idioma y devuelve la salida limpia', async () => {
    const { stt, requests } = setup();

    await expect(stt.transcribe(clip, { language: 'es' })).resolves.toBe('hola mundo');

    const [request] = requests;
    expect(request!.url).toBe('http://127.0.0.1:9000/inference');
    expect(request!.form.get('language')).toBe('es');
    expect(request!.form.get('response_format')).toBe('json');
    expect(request!.form.get('no_timestamps')).toBe('true');
    expect(request!.form.get('prompt')).toBeNull();
    const file = request!.form.get('file') as File;
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array(clip.data));
  });

  it('usa autodetección si no se indica idioma y envía el prompt configurado', async () => {
    const { stt, requests } = setup({ prompt: 'Claudoice, TypeScript' });

    await stt.transcribe(clip);

    expect(requests[0]!.form.get('language')).toBe('auto');
    expect(requests[0]!.form.get('prompt')).toBe('Claudoice, TypeScript');
  });

  it('carga el modelo una sola vez y lo reutiliza entre frases', async () => {
    const { stt, launch, requests } = setup();

    await stt.transcribe(clip);
    await stt.transcribe(clip);
    await stt.transcribe(clip);

    expect(launch).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(3);
  });

  it('warmUp arranca el servidor antes de la primera frase', async () => {
    const { stt, launch } = setup();

    await stt.warmUp!();
    expect(launch).toHaveBeenCalledTimes(1);

    await stt.transcribe(clip);
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('release detiene el servidor y el siguiente uso lo vuelve a arrancar', async () => {
    const { stt, launch, servers, requests } = setup();
    await stt.transcribe(clip);

    await stt.release!();
    expect(servers[0]!.stop).toHaveBeenCalledTimes(1);

    await stt.transcribe(clip);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(requests[1]!.url).toBe('http://127.0.0.1:9001/inference');
  });

  it('release sin servidor arrancado no hace nada', async () => {
    const { stt, launch } = setup();
    await expect(stt.release!()).resolves.toBeUndefined();
    expect(launch).not.toHaveBeenCalled();
  });

  it('relanza el servidor si el proceso murió', async () => {
    const { stt, launch, servers } = setup();
    await stt.transcribe(clip);

    servers[0]!.crash();
    await nextTick();

    await expect(stt.transcribe(clip)).resolves.toBe('hola mundo');
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('si no llega a arrancar, informa del error y el siguiente uso lo reintenta', async () => {
    const { stt, launch } = setup();
    launch.mockRejectedValueOnce(new VoiceError('PROVIDER_FAILED', 'no arranca'));

    await expect(stt.transcribe(clip)).rejects.toMatchObject({ code: 'PROVIDER_FAILED', message: 'no arranca' });
    await expect(stt.transcribe(clip)).resolves.toBe('hola mundo');
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('un warmUp fallido no deja el servidor marcado como arrancado', async () => {
    const { stt, launch } = setup();
    launch.mockRejectedValueOnce(new VoiceError('PROVIDER_FAILED', 'no arranca'));

    await expect(stt.warmUp!()).rejects.toMatchObject({ code: 'PROVIDER_FAILED' });
    await expect(stt.transcribe(clip)).resolves.toBe('hola mundo');
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('cancelar mientras carga el modelo lanza ABORTED sin detener el servidor', async () => {
    const { launch, servers } = fakeLaunch();
    let finishLoading!: () => void;
    const slowLaunch = vi.fn<LaunchWhisperServer>(async (launchConfig) => {
      await new Promise<void>((resolve) => {
        finishLoading = resolve;
      });
      return launch(launchConfig);
    });
    const stt = whisperCppStt(config, { launch: slowLaunch, fetch: fakeFetch().fetch, fileExists: modelExists });
    const controller = new AbortController();

    const pending = stt.transcribe(clip, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });

    finishLoading();
    await expect(stt.transcribe(clip)).resolves.toBe('hola mundo');
    expect(slowLaunch).toHaveBeenCalledTimes(1);
    expect(servers[0]!.stop).not.toHaveBeenCalled();
  });

  it('lanza MODEL_MISSING sin arrancar nada si falta el modelo', async () => {
    const { launch } = fakeLaunch();
    const stt = whisperCppStt(config, { launch, fetch: fakeFetch().fetch, fileExists: async () => false });

    await expect(stt.transcribe(clip)).rejects.toMatchObject({
      code: 'MODEL_MISSING',
      message: expect.stringContaining('npm run download-model'),
    });
    expect(launch).not.toHaveBeenCalled();
  });

  it('activa el VAD por defecto si su modelo está descargado', async () => {
    const { stt, launch } = setup();
    await stt.warmUp!();
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ vadModel: DEFAULT_WHISPER_VAD_MODEL }));
  });

  it('arranca sin VAD si el modelo por defecto no está descargado', async () => {
    const { launch } = fakeLaunch();
    const fileExists = async (path: string) => path !== DEFAULT_WHISPER_VAD_MODEL;
    const stt = whisperCppStt(config, { launch, fetch: fakeFetch().fetch, fileExists });

    await stt.warmUp!();

    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ vadModel: undefined }));
  });

  it('lanza MODEL_MISSING si falta el modelo de VAD configurado', async () => {
    const { launch } = fakeLaunch();
    const fileExists = async (path: string) => path !== '/models/vad.bin';
    const stt = whisperCppStt({ ...config, vadModel: '/models/vad.bin' }, { launch, fetch: fakeFetch().fetch, fileExists });

    await expect(stt.transcribe(clip)).rejects.toMatchObject({
      code: 'MODEL_MISSING',
      message: expect.stringContaining('/models/vad.bin'),
    });
    expect(launch).not.toHaveBeenCalled();
  });

  it('rechaza audio que no sea WAV', async () => {
    const { stt } = setup();
    await expect(stt.transcribe({ data: new Uint8Array([1]), mimeType: 'audio/mpeg' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('si whisper-server no responde a tiempo, falla y lo relanza en la siguiente frase', async () => {
    const { launch, servers } = fakeLaunch();
    let calls = 0;
    const doFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      if (++calls > 1) return Response.json({ text: 'hola' });
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      });
    }) as typeof fetch;
    const stt = whisperCppStt(config, { launch, fetch: doFetch, fileExists: modelExists, inferenceTimeoutMs: 20 });

    await expect(stt.transcribe(clip)).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringContaining('no respondió'),
    });
    expect(servers[0]!.stop).toHaveBeenCalledTimes(1);

    await expect(stt.transcribe(clip)).resolves.toBe('hola');
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('cancelar durante la transcripción no reinicia el servidor', async () => {
    const { launch, servers } = fakeLaunch();
    const doFetch = (async (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      })) as typeof fetch;
    const stt = whisperCppStt(config, { launch, fetch: doFetch, fileExists: modelExists });
    const controller = new AbortController();

    const pending = stt.transcribe(clip, { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);

    await expect(pending).rejects.toBeDefined();
    expect(servers[0]!.stop).not.toHaveBeenCalled();
  });

  it('informa del error que devuelve whisper-server', async () => {
    const { stt } = setup({}, () => Response.json({ error: 'failed to read audio data' }, { status: 400 }));
    await expect(stt.transcribe(clip)).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringContaining('failed to read audio data'),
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

const status = (code: number) => new Response(null, { status: code });
const refused = () => new TypeError('fetch failed');

describe('launchWhisperServer', () => {
  it('arranca whisper-server en un puerto libre sin heredar stdout y espera a que cargue el modelo', async () => {
    const { spawn, spawnFake, child } = fakeServerProcess();
    const health = vi.fn(async () => status(200)).mockResolvedValueOnce(status(503));
    const exitListeners = process.listenerCount('exit');

    const server = await launchWhisperServer(
      { ...config, threads: 4, vadModel: '/models/vad.bin' },
      { spawn, fetch: health as unknown as typeof fetch, findPort: async () => 8123, pollMs: 1 },
    );

    expect(server.url).toBe('http://127.0.0.1:8123');
    expect(spawnFake).toHaveBeenCalledWith(
      'whisper-server',
      [
        '-m', '/models/ggml-test.bin', '--host', '127.0.0.1', '--port', '8123', '--suppress-nst',
        '-t', '4', '--vad', '-vm', '/models/vad.bin', '-vt', '0.35', '-vspd', '100', '-vsd', '300', '-vp', '200',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    expect(health).toHaveBeenCalledTimes(2);
    expect(health).toHaveBeenCalledWith('http://127.0.0.1:8123/health', expect.anything());
    expect(process.listenerCount('exit')).toBe(exitListeners + 1);

    await server.stop();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(process.listenerCount('exit')).toBe(exitListeners);
  });

  it('limpia huérfanos antes de arrancar y registra el proceso hasta que termina', async () => {
    const { spawn, spawnFake, child } = fakeServerProcess();
    Object.assign(child, { pid: 4321 });
    const unregister = vi.fn(async () => {});
    const children = { reapOrphans: vi.fn(async () => 0), register: vi.fn(async () => unregister) };

    const server = await launchWhisperServer(config, {
      spawn,
      fetch: (async () => status(200)) as unknown as typeof fetch,
      findPort: async () => 8123,
      pollMs: 1,
      children,
    });

    expect(children.reapOrphans.mock.invocationCallOrder[0]).toBeLessThan(spawnFake.mock.invocationCallOrder[0]!);
    expect(children.register).toHaveBeenCalledWith({ pid: 4321, signature: ['whisper-server', '--port 8123'] });
    expect(unregister).not.toHaveBeenCalled();

    await server.stop();
    await nextTick();
    expect(unregister).toHaveBeenCalledTimes(1);
  });

  it('explica cómo instalar whisper-cpp si no encuentra el ejecutable', async () => {
    const { spawn, child } = fakeServerProcess();
    const health = vi.fn(async () => {
      child.emit('error', Object.assign(new Error('spawn whisper-server ENOENT'), { code: 'ENOENT' }));
      throw refused();
    });

    await expect(
      launchWhisperServer(config, { spawn, fetch: health as unknown as typeof fetch, findPort: async () => 8123, pollMs: 1 }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringContaining('brew install whisper-cpp'),
    });
  });

  it('incluye el stderr de whisper-server si se cierra al arrancar', async () => {
    const { spawn, child } = fakeServerProcess();
    const health = vi
      .fn(async (): Promise<Response> => {
        child.emit('close', 1);
        throw refused();
      })
      .mockImplementationOnce(async () => {
        child.stderr.write('error: failed to load model');
        return status(503);
      });

    await expect(
      launchWhisperServer(config, { spawn, fetch: health as unknown as typeof fetch, findPort: async () => 8123, pollMs: 5 }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringContaining('failed to load model'),
    });
  });

  it('detiene el proceso y falla si el modelo no carga a tiempo', async () => {
    const { spawn, child } = fakeServerProcess();
    const health = vi.fn(async () => status(503));

    await expect(
      launchWhisperServer(config, {
        spawn,
        fetch: health as unknown as typeof fetch,
        findPort: async () => 8123,
        pollMs: 1,
        timeoutMs: 20,
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_FAILED', message: expect.stringContaining('no terminó de cargar') });
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });
});

describe('whisperCppConfigSchema', () => {
  it('aplica valores por defecto', () => {
    expect(whisperCppConfigSchema.parse({})).toEqual({ binary: 'whisper-server', model: DEFAULT_WHISPER_MODEL });
  });

  it('convierte los hilos desde texto y rechaza valores inválidos', () => {
    expect(whisperCppConfigSchema.parse({ threads: '4' }).threads).toBe(4);
    expect(whisperCppConfigSchema.safeParse({ threads: 'muchos' }).success).toBe(false);
  });
});

runSttContract({
  name: 'whisper-cpp (servidor simulado)',
  create: () => setup().stt,
});
