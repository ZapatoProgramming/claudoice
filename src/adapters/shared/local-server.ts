import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { VoiceError, abortedError } from '../../core/errors.js';
import type { ChildRegistry } from './child-registry.js';

export const LOCAL_HOST = '127.0.0.1';
const HEALTH_POLL_MS = 100;
const STOP_GRACE_MS = 3_000;

/** Un servidor HTTP local en marcha con su modelo ya cargado (whisper-server, kokoro-server). */
export interface LocalServer {
  /** URL base, p. ej. http://127.0.0.1:53124 */
  readonly url: string;
  /** Resuelve cuando el proceso termina, por el motivo que sea. */
  readonly exited: Promise<void>;
  /** Detiene el proceso y espera a que termine. */
  stop(): Promise<void>;
  /** Últimas líneas de su stderr: explican por qué murió si se cae en mitad de una petición. */
  readonly stderrTail?: () => string;
}

export interface LocalServerSpec {
  /** Nombre del servidor en los mensajes de error. */
  readonly name: string;
  readonly binary: string;
  /** Argumentos para que escuche en LOCAL_HOST y `port`. */
  readonly args: (port: number) => readonly string[];
  /** Qué hacer si no existe `binary`, p. ej. "Instálalo con: brew install whisper-cpp". */
  readonly installHint: string;
  readonly startupTimeoutMs: number;
  /**
   * Fragmentos de su línea de comando para reconocerlo como huérfano.
   * Por defecto, el nombre del ejecutable y `--port N`.
   */
  readonly signature?: (port: number) => readonly string[];
}

export interface LaunchLocalServerDeps {
  readonly spawn?: typeof spawn;
  readonly fetch?: typeof fetch;
  readonly findPort?: () => Promise<number>;
  readonly timeoutMs?: number;
  readonly pollMs?: number;
  /** Registro para matar el proceso si el servidor MCP muere sin poder hacerlo (p. ej. con SIGKILL). */
  readonly children?: ChildRegistry;
}

/** Arranca el servidor en un puerto libre y resuelve cuando `/health` responde 200. */
export async function launchLocalServer(spec: LocalServerSpec, deps: LaunchLocalServerDeps = {}): Promise<LocalServer> {
  const spawnProcess = deps.spawn ?? spawn;
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? spec.startupTimeoutMs;
  const pollMs = deps.pollMs ?? HEALTH_POLL_MS;

  // Antes de cargar otro modelo, libera la memoria de los que dejó un chat que murió sin detenerlos.
  await deps.children?.reapOrphans().catch(() => 0);

  const port = await (deps.findPort ?? freePort)();
  const url = `http://${LOCAL_HOST}:${port}`;

  // stdout nunca se hereda: pertenece al protocolo MCP.
  const child = spawnProcess(spec.binary, [...spec.args(port)], { stdio: ['ignore', 'ignore', 'pipe'] });

  let running = true;
  let spawnError: NodeJS.ErrnoException | undefined;
  let stderrTail = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1000);
  });
  const exited = new Promise<void>((resolve) => {
    child.on('error', (error: NodeJS.ErrnoException) => {
      spawnError = error;
      running = false;
      resolve();
    });
    child.on('close', () => {
      running = false;
      resolve();
    });
  });

  // Si el servidor MCP termina, el hijo no debe quedarse huérfano con el modelo en memoria.
  const killOnExit = () => child.kill('SIGTERM');
  process.once('exit', killOnExit);
  void exited.then(() => process.removeListener('exit', killOnExit));

  // Con SIGKILL el evento 'exit' no llega: el registro permite matarlo en el siguiente arranque.
  const signature = spec.signature?.(port) ?? [basename(spec.binary), `--port ${port}`];
  const registration =
    deps.children && child.pid !== undefined
      ? deps.children.register({ pid: child.pid, signature }).catch(() => undefined)
      : undefined;
  void exited.then(async () => (await registration)?.()).catch(() => {});

  const stop = async () => {
    if (!running) return;
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS);
    await exited;
    clearTimeout(force);
  };

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (!running) {
      if (spawnError?.code === 'ENOENT') {
        throw new VoiceError('PROVIDER_FAILED', `No encuentro "${spec.binary}". ${spec.installHint}`, {
          cause: spawnError,
        });
      }
      throw new VoiceError(
        'PROVIDER_FAILED',
        `${spec.name} se cerró al arrancar. ${stderrTail.trim().slice(-500)}`.trim(),
        { cause: spawnError },
      );
    }
    if (await isHealthy(doFetch, url)) return { url, exited, stop, stderrTail: () => stderrTail.trim() };
    if (Date.now() >= deadline) {
      await stop();
      throw new VoiceError(
        'PROVIDER_FAILED',
        `${spec.name} no terminó de cargar el modelo en ${Math.round(timeoutMs / 1000)} s.`,
      );
    }
    await Promise.race([delay(pollMs), exited]);
  }
}

/** Espera `promise` salvo que se cancele antes. Cancelar no detiene el trabajo que hay detrás. */
export function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortedError(signal.reason));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** Mientras carga, el servidor responde 503 (whisper-server) o aún no escucha (kokoro-server). */
async function isHealthy(doFetch: typeof fetch, url: string): Promise<boolean> {
  try {
    const response = await doFetch(`${url}/health`, { signal: AbortSignal.timeout(1_000) });
    // Sin leer el cuerpo, cada sondeo (cada 100 ms mientras carga) retiene su conexión hasta el recolector de basura.
    void response.body?.cancel().catch(() => {});
    return response.ok;
  } catch {
    return false;
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, LOCAL_HOST, () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => (port ? resolve(port) : reject(new Error('No se pudo reservar un puerto libre.'))));
    });
  });
}
