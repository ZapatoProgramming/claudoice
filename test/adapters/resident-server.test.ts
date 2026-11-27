import { describe, expect, it, vi } from 'vitest';
import type { LocalServer } from '../../src/adapters/shared/local-server.js';
import { replyErrorDetail, replyJson, residentServer } from '../../src/adapters/shared/resident-server.js';
import { VoiceError } from '../../src/core/errors.js';

/** Servidor simulado: cuenta arranques y paradas, y puede morir a voluntad. */
function fakeLaunch() {
  const servers: { url: string; exited: Promise<void>; stop: ReturnType<typeof vi.fn>; crash: () => void }[] = [];
  const launch = vi.fn(async (): Promise<LocalServer> => {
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

function fakeFetch(reply: () => Response = () => new Response('ok')) {
  const urls: string[] = [];
  const doFetch = vi.fn(async (input: string | URL | Request) => {
    urls.push(String(input));
    return reply();
  });
  return { fetch: doFetch as unknown as typeof fetch, urls };
}

/** fetch que solo termina si se aborta su señal. */
const hangingFetch = (async (_input: string | URL | Request, init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
  })) as typeof fetch;

const nextTick = () => new Promise((resolve) => setImmediate(resolve));

function setup(reply?: () => Response) {
  const { launch, servers } = fakeLaunch();
  const http = fakeFetch(reply);
  const server = residentServer({ name: 'test-server', launch, requestTimeoutMs: 60_000, fetch: http.fetch });
  return { server, launch, servers, urls: http.urls };
}

describe('residentServer', () => {
  it('pide a la URL del servidor y devuelve la respuesta leída entera', async () => {
    const { server, urls } = setup(() => new Response(new Uint8Array([1, 2, 3]), { status: 201 }));

    const reply = await server.request('/synthesize', { method: 'POST' });

    expect(urls).toEqual(['http://127.0.0.1:9000/synthesize']);
    expect(reply).toEqual({ ok: true, status: 201, data: new Uint8Array([1, 2, 3]) });
  });

  it('arranca el servidor una sola vez, también si warmUp llegó antes', async () => {
    const { server, launch } = setup();

    await server.warmUp();
    await server.request('/a');
    await server.request('/b');

    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('release detiene el servidor y el siguiente uso lo vuelve a arrancar', async () => {
    const { server, launch, servers, urls } = setup();
    await server.request('/a');

    await server.release();
    expect(servers[0]!.stop).toHaveBeenCalledTimes(1);

    await server.request('/a');
    expect(launch).toHaveBeenCalledTimes(2);
    expect(urls[1]).toBe('http://127.0.0.1:9001/a');
  });

  it('release sin servidor arrancado no hace nada', async () => {
    const { server, launch } = setup();
    await expect(server.release()).resolves.toBeUndefined();
    expect(launch).not.toHaveBeenCalled();
  });

  it('relanza el servidor si el proceso murió', async () => {
    const { server, launch, servers } = setup();
    await server.request('/a');

    servers[0]!.crash();
    await nextTick();

    await server.request('/a');
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('si no llega a arrancar, informa del error y el siguiente uso lo reintenta', async () => {
    const { server, launch } = setup();
    launch.mockRejectedValueOnce(new VoiceError('MODEL_MISSING', 'falta el modelo'));

    await expect(server.warmUp()).rejects.toMatchObject({ code: 'MODEL_MISSING' });
    await expect(server.request('/a')).resolves.toMatchObject({ ok: true });
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('rechaza con ABORTED sin arrancar nada si ya está cancelada', async () => {
    const { server, launch } = setup();
    const controller = new AbortController();
    controller.abort();

    await expect(server.request('/a', { signal: controller.signal })).rejects.toMatchObject({ code: 'ABORTED' });
    expect(launch).not.toHaveBeenCalled();
  });

  it('cancelar mientras arranca lanza ABORTED sin detener el servidor', async () => {
    const { launch, servers } = fakeLaunch();
    let finishLoading!: () => void;
    const slowLaunch = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        finishLoading = resolve;
      });
      return launch();
    });
    const server = residentServer({ name: 'test-server', launch: slowLaunch, requestTimeoutMs: 60_000, fetch: fakeFetch().fetch });
    const controller = new AbortController();

    const pending = server.request('/a', { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });

    finishLoading();
    await expect(server.request('/a')).resolves.toMatchObject({ ok: true });
    expect(slowLaunch).toHaveBeenCalledTimes(1);
    expect(servers[0]!.stop).not.toHaveBeenCalled();
  });

  it('si no responde a tiempo, lo detiene, falla con su nombre y lo relanza en la siguiente petición', async () => {
    const { launch, servers } = fakeLaunch();
    let calls = 0;
    const doFetch = (async (input: string | URL | Request, init?: RequestInit) =>
      ++calls > 1 ? new Response('ok') : hangingFetch(input, init)) as typeof fetch;
    const server = residentServer({ name: 'test-server', launch, requestTimeoutMs: 20, fetch: doFetch });

    await expect(server.request('/a')).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringMatching(/^test-server no respondió/),
    });
    expect(servers[0]!.stop).toHaveBeenCalledTimes(1);

    await expect(server.request('/a')).resolves.toMatchObject({ ok: true });
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('si el proceso muere en mitad de la petición, lo explica con su stderr y la siguiente lo relanza', async () => {
    const { launch, servers } = fakeLaunch();
    let calls = 0;
    const doFetch = (async () => {
      if (++calls > 1) return new Response('ok');
      servers[0]!.crash();
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const crashing = vi.fn(async () => ({ ...(await launch()), stderrTail: () => 'failed assertion in Metal' }));
    const server = residentServer({ name: 'test-server', launch: crashing, requestTimeoutMs: 60_000, fetch: doFetch });

    await expect(server.request('/a')).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringMatching(/^test-server se cerró mientras respondía.*failed assertion in Metal$/),
    });

    await expect(server.request('/a')).resolves.toMatchObject({ ok: true });
    expect(crashing).toHaveBeenCalledTimes(2);
  });

  it('si la conexión falla pero el proceso sigue vivo, propaga el error original', async () => {
    const { launch } = fakeLaunch();
    const doFetch = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const server = residentServer({ name: 'test-server', launch, requestTimeoutMs: 60_000, fetch: doFetch });

    await expect(server.request('/a')).rejects.toThrow('fetch failed');
  }, 5_000);

  it('tras un cuelgue no arranca otro servidor hasta que el anterior se detuvo', async () => {
    const { launch, servers } = fakeLaunch();
    let calls = 0;
    const doFetch = (async (input: string | URL | Request, init?: RequestInit) =>
      ++calls > 1 ? new Response('ok') : hangingFetch(input, init)) as typeof fetch;
    const server = residentServer({ name: 'test-server', launch, requestTimeoutMs: 20, fetch: doFetch });

    await server.warmUp();
    let finishStopping!: () => void;
    servers[0]!.stop.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishStopping = resolve;
        }),
    );

    await expect(server.request('/a')).rejects.toMatchObject({ code: 'PROVIDER_FAILED' });
    const next = server.request('/a');
    await nextTick();
    expect(launch).toHaveBeenCalledTimes(1);

    finishStopping();
    await expect(next).resolves.toMatchObject({ ok: true });
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('cancelar durante la petición no reinicia el servidor', async () => {
    const { launch, servers } = fakeLaunch();
    const server = residentServer({ name: 'test-server', launch, requestTimeoutMs: 60_000, fetch: hangingFetch });
    const controller = new AbortController();

    const pending = server.request('/a', { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);

    await expect(pending).rejects.toBeDefined();
    expect(servers[0]!.stop).not.toHaveBeenCalled();
  });
});

describe('replyJson / replyErrorDetail', () => {
  const reply = (body: string, status = 500) => ({ ok: false, status, data: new TextEncoder().encode(body) });

  it('lee el cuerpo JSON y su campo error', () => {
    expect(replyJson(reply('{"text":"hola"}'))).toEqual({ text: 'hola' });
    expect(replyErrorDetail(reply('{"error":"sin voz"}'))).toBe('sin voz');
  });

  it('sin JSON válido, usa un objeto vacío y el código HTTP', () => {
    expect(replyJson(reply('boom'))).toEqual({});
    expect(replyJson(reply('[1,2]'))).toEqual({});
    expect(replyErrorDetail(reply('boom', 502))).toBe('respuesta HTTP 502');
  });
});
