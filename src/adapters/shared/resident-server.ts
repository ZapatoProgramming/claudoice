import { VoiceError, throwIfAborted } from '../../core/errors.js';
import { untilAborted, type LocalServer } from './local-server.js';

export interface ResidentServerOptions {
  /** Nombre del servidor en los mensajes de error, p. ej. "whisper-server". */
  readonly name: string;
  /** Arranca el servidor. Puede comprobar antes sus requisitos (p. ej. que exista el modelo) y lanzar VoiceError. */
  readonly launch: () => Promise<LocalServer>;
  /** Límite de cada petición: pasado, el servidor se da por colgado, se detiene y la siguiente lo relanza. */
  readonly requestTimeoutMs: number;
  readonly fetch?: typeof fetch;
}

/** Respuesta ya leída entera, dentro del límite de la petición. */
export interface ServerReply {
  readonly ok: boolean;
  readonly status: number;
  readonly data: Uint8Array;
}

export interface ServerRequest extends Omit<RequestInit, 'signal'> {
  readonly signal?: AbortSignal;
}

/**
 * Un servidor local con el modelo cargado que vive entre peticiones. Arranca con `warmUp` (o con la primera petición)
 * y se detiene con `release`. Si no llega a arrancar o el proceso muere, el siguiente uso lo relanza.
 */
export interface ResidentServer {
  warmUp(): Promise<void>;
  release(): Promise<void>;
  /** Arranca el servidor si hace falta, hace la petición a `path` y lee la respuesta completa. */
  request(path: string, init?: ServerRequest): Promise<ServerReply>;
}

/** Tras perder la conexión, cuánto se espera a que el proceso confirme que murió. */
const EXIT_GRACE_MS = 1_000;

export function residentServer(options: ResidentServerOptions): ResidentServer {
  const doFetch = options.fetch ?? fetch;
  let server: Promise<LocalServer> | undefined;
  // Parada en curso de un servidor descartado: el siguiente no arranca hasta que termine, para no tener dos modelos cargados.
  let stopping: Promise<void> = Promise.resolve();

  const discard = (running: LocalServer) => {
    const stopped = running.stop().catch(() => {});
    stopping = Promise.all([stopping, stopped]).then(() => {});
  };

  const ensureServer = (): Promise<LocalServer> => {
    if (server) return server;

    const starting = stopping.then(() => options.launch());
    server = starting;

    const forget = () => {
      if (server === starting) server = undefined;
    };
    starting.then((running) => running.exited.then(forget), forget);
    return starting;
  };

  return {
    async warmUp() {
      await ensureServer();
    },

    async release() {
      const current = server;
      server = undefined;
      const running = await current?.catch(() => undefined);
      await running?.stop();
    },

    async request(path, { signal, ...init } = {}) {
      throwIfAborted(signal);

      // Cancelar solo deja de esperar: el modelo sigue cargándose para la siguiente petición.
      const starting = ensureServer();
      const running = await untilAborted(starting, signal);

      // Límite propio: un servidor colgado no puede dejar a Claude esperando para siempre.
      const timeout = AbortSignal.timeout(options.requestTimeoutMs);
      try {
        const response = await doFetch(`${running.url}${path}`, {
          ...init,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        const data = new Uint8Array(await response.arrayBuffer());
        throwIfAborted(signal);
        return { ok: response.ok, status: response.status, data };
      } catch (error) {
        if (signal?.aborted) throw error;
        if (timeout.aborted) {
          // Se descarta para que la siguiente petición arranque uno nuevo en lugar de volver a esperar a este.
          if (server === starting) server = undefined;
          discard(running);
          throw new VoiceError(
            'PROVIDER_FAILED',
            `${options.name} no respondió en ${Math.round(options.requestTimeoutMs / 1000)} s; se reiniciará en la siguiente frase.`,
            { cause: error },
          );
        }
        // Conexión cortada: si el proceso murió, se explica por qué. `ensureServer` ya lo olvidó y la siguiente lo relanza.
        if (await exitsWithin(running, EXIT_GRACE_MS)) {
          const detail = running.stderrTail?.().slice(-300);
          throw new VoiceError(
            'PROVIDER_FAILED',
            `${options.name} se cerró mientras respondía; se reiniciará en la siguiente frase.${detail ? ` ${detail}` : ''}`,
            { cause: error },
          );
        }
        throw error;
      }
    },
  };
}

async function exitsWithin(running: LocalServer, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([running.exited.then(() => true), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** El cuerpo JSON de la respuesta, o un objeto vacío si no lo es. */
export function replyJson(reply: ServerReply): Record<string, unknown> {
  try {
    const body: unknown = JSON.parse(new TextDecoder().decode(reply.data));
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** El `error` que devuelve el servidor o, si no trae ninguno, el código HTTP. */
export function replyErrorDetail(reply: ServerReply): string {
  const { error } = replyJson(reply);
  return typeof error === 'string' ? error : `respuesta HTTP ${reply.status}`;
}
