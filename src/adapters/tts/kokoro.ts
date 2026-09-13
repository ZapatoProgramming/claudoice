import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { VoiceError, throwIfAborted } from '../../core/errors.js';
import type { TextToSpeech } from '../../core/ports.js';
import { defineProvider, readEnv } from '../registry.js';
import { fileChildRegistry } from '../shared/child-registry.js';
import {
  LOCAL_HOST,
  launchLocalServer,
  untilAborted,
  type LaunchLocalServerDeps,
  type LocalServer,
} from '../shared/local-server.js';

/** Raíz del paquete; se resuelve igual desde src/ que desde dist/. */
const PACKAGE_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** El .venv del proyecto, donde se instalan kokoro y soundfile. */
export const DEFAULT_KOKORO_PYTHON = join(PACKAGE_ROOT, '.venv', 'bin', 'python');
export const KOKORO_SERVER_SCRIPT = join(PACKAGE_ROOT, 'scripts', 'kokoro-server.py');

/** Importar torch, cargar el modelo y la voz tarda unos segundos; la primera vez además los descarga. */
export const KOKORO_STARTUP_TIMEOUT_MS = 120_000;
/** Una respuesta de 1–3 frases se genera en pocos segundos: pasado un minuto, el servidor está colgado. */
export const KOKORO_SYNTHESIS_TIMEOUT_MS = 60_000;

export const kokoroConfigSchema = z.object({
  /** Intérprete de Python con kokoro y soundfile instalados. */
  python: z.string().min(1).default(DEFAULT_KOKORO_PYTHON),
  /** Idioma de Kokoro: 'e' español, 'a' inglés americano, 'b' inglés británico… */
  langCode: z.string().min(1).default('e'),
  /** Voces en español: ef_dora, em_alex, em_santa. */
  voice: z.string().min(1).default('em_santa'),
  speed: z.coerce
    .number()
    .positive('KOKORO_SPEED debe ser mayor que 0')
    .max(4, 'KOKORO_SPEED debe ser como mucho 4')
    .default(1),
});

export type KokoroConfig = z.infer<typeof kokoroConfigSchema>;

export type LaunchKokoroServer = (config: KokoroConfig) => Promise<LocalServer>;

export interface KokoroDeps {
  readonly launch?: LaunchKokoroServer;
  readonly fetch?: typeof fetch;
  readonly synthesisTimeoutMs?: number;
}

/**
 * TTS local con Kokoro. Mantiene un kokoro-server (scripts/kokoro-server.py) con el modelo y la voz cargados y le pide
 * cada frase por HTTP. Arranca con `warmUp` (o con la primera frase) y se detiene con `release`. Si una frase no
 * responde a tiempo, el servidor se descarta y se relanza.
 */
export function kokoroTts(config: KokoroConfig, deps: KokoroDeps = {}): TextToSpeech {
  const launch = deps.launch ?? launchKokoroServer;
  const doFetch = deps.fetch ?? fetch;
  const synthesisTimeoutMs = deps.synthesisTimeoutMs ?? KOKORO_SYNTHESIS_TIMEOUT_MS;
  let server: Promise<LocalServer> | undefined;

  const ensureServer = (): Promise<LocalServer> => {
    if (server) return server;

    const starting = launch(config);
    server = starting;

    // Si no llega a arrancar o el proceso muere, el siguiente uso lo relanza.
    const forget = () => {
      if (server === starting) server = undefined;
    };
    starting.then((running) => running.exited.then(forget), forget);
    return starting;
  };

  return {
    id: 'kokoro',

    async warmUp() {
      await ensureServer();
    },

    async release() {
      const current = server;
      server = undefined;
      const running = await current?.catch(() => undefined);
      await running?.stop();
    },

    async synthesize(text, { signal } = {}) {
      throwIfAborted(signal);

      // Cancelar solo deja de esperar: el modelo sigue cargándose para la siguiente frase.
      const starting = ensureServer();
      const running = await untilAborted(starting, signal);

      // Límite propio: un kokoro-server colgado no puede dejar a Claude sin voz para siempre.
      const timeout = AbortSignal.timeout(synthesisTimeoutMs);
      const timedOut = () => timeout.aborted && !signal?.aborted;
      const hung = () => {
        // Se descarta para que la siguiente frase arranque uno nuevo en lugar de volver a esperar a este.
        if (server === starting) server = undefined;
        void running.stop().catch(() => {});
        return new VoiceError(
          'PROVIDER_FAILED',
          `kokoro-server no respondió en ${Math.round(synthesisTimeoutMs / 1000)} s; se reiniciará en la siguiente frase.`,
        );
      };

      let response: Response;
      let data: Uint8Array;
      try {
        response = await doFetch(`${running.url}/synthesize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        data = new Uint8Array(await response.arrayBuffer());
      } catch (error) {
        throw timedOut() ? hung() : error;
      }
      throwIfAborted(signal);

      if (!response.ok) {
        throw new VoiceError('PROVIDER_FAILED', `kokoro-server no pudo generar el audio: ${errorDetail(data, response.status)}`);
      }
      if (data.byteLength === 0) throw new VoiceError('PROVIDER_FAILED', 'kokoro-server devolvió un audio vacío.');
      return { data, mimeType: 'audio/wav' };
    },
  };
}

function errorDetail(data: Uint8Array, status: number): string {
  try {
    const body = JSON.parse(new TextDecoder().decode(data)) as { error?: unknown };
    if (typeof body.error === 'string') return body.error;
  } catch {
    // Sin cuerpo JSON: basta con el código.
  }
  return `respuesta HTTP ${status}`;
}

/** Arranca kokoro-server en un puerto libre y resuelve cuando el modelo y la voz están cargados. */
export function launchKokoroServer(config: KokoroConfig, deps: LaunchLocalServerDeps = {}): Promise<LocalServer> {
  return launchLocalServer(
    {
      name: 'kokoro-server',
      binary: config.python,
      installHint:
        'Crea el entorno con: python3 -m venv .venv && .venv/bin/pip install kokoro soundfile, o indica otro intérprete en KOKORO_PYTHON.',
      startupTimeoutMs: KOKORO_STARTUP_TIMEOUT_MS,
      args: (port) => [
        KOKORO_SERVER_SCRIPT,
        '--host', LOCAL_HOST,
        '--port', String(port),
        '--lang', config.langCode,
        '--voice', config.voice,
        '--speed', String(config.speed),
      ],
      // El Python de macOS puede reescribir argv[0]; el nombre del script sí se conserva en la línea de comando.
      signature: (port) => ['kokoro-server.py', `--port ${port}`],
    },
    deps,
  );
}

export const kokoro = defineProvider({
  kind: 'tts',
  id: 'kokoro',
  description: 'Kokoro local con voces naturales (kokoro-server con el modelo cargado mientras la voz está activa). Gratis y offline.',
  configSchema: kokoroConfigSchema,
  fromEnv: (env) => ({
    python: readEnv(env, 'KOKORO_PYTHON'),
    langCode: readEnv(env, 'KOKORO_LANG'),
    voice: readEnv(env, 'KOKORO_VOICE'),
    speed: readEnv(env, 'KOKORO_SPEED'),
  }),
  create: (config) =>
    kokoroTts(config, {
      launch: (launchConfig) => launchKokoroServer(launchConfig, { children: fileChildRegistry() }),
    }),
});
