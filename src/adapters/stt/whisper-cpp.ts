import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { VoiceError, throwIfAborted } from '../../core/errors.js';
import type { SpeechToText } from '../../core/ports.js';
import { defineProvider, readEnv } from '../registry.js';
import { fileChildRegistry } from '../shared/child-registry.js';
import {
  LOCAL_HOST,
  launchLocalServer,
  untilAborted,
  type LaunchLocalServerDeps,
  type LocalServer,
} from '../shared/local-server.js';

export const DEFAULT_WHISPER_MODEL = join(homedir(), '.cache', 'claudoice', 'ggml-large-v3-turbo.bin');
/** Silero VAD: si el audio no tiene voz, Whisper no transcribe nada en lugar de inventar frases. */
export const DEFAULT_WHISPER_VAD_MODEL = join(homedir(), '.cache', 'claudoice', 'ggml-silero-v6.2.0.bin');

/** Cargar el modelo tarda unos segundos; la primera vez Metal además compila sus kernels. */
export const WHISPER_STARTUP_TIMEOUT_MS = 120_000;
/** Una frase de 90 s tarda segundos con Metal: pasado un minuto, el servidor está colgado. */
export const WHISPER_INFERENCE_TIMEOUT_MS = 60_000;
/** Umbral de voz, duración mínima de voz (ms), silencio mínimo para partir segmentos (ms) y margen (ms). */
const WHISPER_VAD_ARGS = ['-vt', '0.35', '-vspd', '100', '-vsd', '300', '-vp', '200'];

export const whisperCppConfigSchema = z.object({
  binary: z.string().min(1).default('whisper-server'),
  model: z.string().min(1).default(DEFAULT_WHISPER_MODEL),
  /** Sin valor, se usa DEFAULT_WHISPER_VAD_MODEL si está descargado. */
  vadModel: z.string().min(1).optional(),
  prompt: z.string().optional(),
  threads: z.coerce.number().int().positive().optional(),
});

export type WhisperCppConfig = z.infer<typeof whisperCppConfigSchema>;

/** Un whisper-server en marcha con el modelo ya cargado. */
export type WhisperServer = LocalServer;

export type LaunchWhisperServer = (config: WhisperCppConfig) => Promise<WhisperServer>;

export interface WhisperCppDeps {
  readonly launch?: LaunchWhisperServer;
  readonly fetch?: typeof fetch;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly inferenceTimeoutMs?: number;
}

/**
 * STT local con whisper.cpp. Mantiene un whisper-server con el modelo cargado y le envía cada frase por HTTP,
 * así el modelo no se vuelve a cargar en cada transcripción. Arranca con `warmUp` (o con la primera frase)
 * y se detiene con `release`. Si una frase no responde a tiempo, el servidor se descarta y se relanza.
 */
export function whisperCppStt(config: WhisperCppConfig, deps: WhisperCppDeps = {}): SpeechToText {
  const launch = deps.launch ?? launchWhisperServer;
  const doFetch = deps.fetch ?? fetch;
  const fileExists = deps.fileExists ?? exists;
  const inferenceTimeoutMs = deps.inferenceTimeoutMs ?? WHISPER_INFERENCE_TIMEOUT_MS;
  let server: Promise<WhisperServer> | undefined;

  const ensureServer = (): Promise<WhisperServer> => {
    if (server) return server;

    const starting = (async () => {
      if (!(await fileExists(config.model))) {
        throw new VoiceError(
          'MODEL_MISSING',
          `No encuentro el modelo de Whisper en ${config.model}. Descárgalo con: npm run download-model`,
        );
      }
      return launch({ ...config, vadModel: await resolveVadModel(config.vadModel, fileExists) });
    })();
    server = starting;

    // Si no llega a arrancar o el proceso muere, el siguiente uso lo relanza.
    const forget = () => {
      if (server === starting) server = undefined;
    };
    starting.then((running) => running.exited.then(forget), forget);
    return starting;
  };

  return {
    id: 'whisper-cpp',

    async warmUp() {
      await ensureServer();
    },

    async release() {
      const current = server;
      server = undefined;
      const running = await current?.catch(() => undefined);
      await running?.stop();
    },

    async transcribe(clip, { signal, language } = {}) {
      throwIfAborted(signal);
      if (clip.mimeType !== 'audio/wav') {
        throw new VoiceError('INVALID_INPUT', `whisper-cpp necesita audio/wav y recibió ${clip.mimeType}.`);
      }

      // Cancelar solo deja de esperar: el modelo sigue cargándose para la siguiente frase.
      const starting = ensureServer();
      const running = await untilAborted(starting, signal);

      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(clip.data)], { type: 'audio/wav' }), 'utterance.wav');
      form.append('language', language ?? 'auto');
      form.append('response_format', 'json');
      form.append('no_timestamps', 'true');
      if (config.prompt) form.append('prompt', config.prompt);

      // Límite propio: un whisper-server colgado no puede dejar la escucha esperando para siempre.
      const timeout = AbortSignal.timeout(inferenceTimeoutMs);
      const timedOut = () => timeout.aborted && !signal?.aborted;
      const hung = () => {
        // Se descarta para que la siguiente frase arranque uno nuevo en lugar de volver a esperar a este.
        if (server === starting) server = undefined;
        void running.stop().catch(() => {});
        return new VoiceError(
          'PROVIDER_FAILED',
          `whisper-server no respondió en ${Math.round(inferenceTimeoutMs / 1000)} s; se reiniciará en la siguiente frase.`,
        );
      };

      const response = await doFetch(`${running.url}/inference`, {
        method: 'POST',
        body: form,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      }).catch((error: unknown): never => {
        throw timedOut() ? hung() : error;
      });
      const body = (await response.json().catch(() => ({}))) as { text?: unknown; error?: unknown };
      throwIfAborted(signal);
      if (timedOut()) throw hung();
      if (!response.ok || typeof body.text !== 'string') {
        const detail = typeof body.error === 'string' ? body.error : `respuesta HTTP ${response.status}`;
        throw new VoiceError('PROVIDER_FAILED', `whisper-server no pudo transcribir: ${detail}`);
      }

      return body.text
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .join(' ');
    },
  };
}

export type LaunchWhisperServerDeps = LaunchLocalServerDeps;

/** Arranca whisper-server en un puerto libre y resuelve cuando el modelo está cargado y acepta peticiones. */
export function launchWhisperServer(
  config: WhisperCppConfig,
  deps: LaunchWhisperServerDeps = {},
): Promise<WhisperServer> {
  return launchLocalServer(
    {
      name: 'whisper-server',
      binary: config.binary,
      installHint: 'Instálalo con: brew install whisper-cpp',
      startupTimeoutMs: WHISPER_STARTUP_TIMEOUT_MS,
      args: (port) => {
        // --suppress-nst evita que rellene el ruido con texto. Decodificación greedy (la de por defecto): en frases
        // cortas apenas pierde precisión frente a beam search y responde bastante antes.
        const args = ['-m', config.model, '--host', LOCAL_HOST, '--port', String(port), '--suppress-nst'];
        if (config.threads) args.push('-t', String(config.threads));
        // --vad descarta el audio sin voz antes de transcribir. Sus valores por defecto recortan sílabas y palabras
        // cortas ("sí"), así que se relajan: umbral más bajo, segmentos más cortos y más margen alrededor de la voz.
        if (config.vadModel) args.push('--vad', '-vm', config.vadModel, ...WHISPER_VAD_ARGS);
        return args;
      },
    },
    deps,
  );
}

/** El VAD es opcional salvo que se configure explícitamente: entonces su ausencia es un error. */
async function resolveVadModel(
  configured: string | undefined,
  fileExists: (path: string) => Promise<boolean>,
): Promise<string | undefined> {
  if (configured === undefined) {
    return (await fileExists(DEFAULT_WHISPER_VAD_MODEL)) ? DEFAULT_WHISPER_VAD_MODEL : undefined;
  }
  if (await fileExists(configured)) return configured;
  throw new VoiceError(
    'MODEL_MISSING',
    `No encuentro el modelo de VAD en ${configured}. Descárgalo con: npm run download-model`,
  );
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export const whisperCpp = defineProvider({
  kind: 'stt',
  id: 'whisper-cpp',
  description: 'Whisper local con whisper.cpp (whisper-server con el modelo cargado mientras la voz está activa). Gratis y offline.',
  configSchema: whisperCppConfigSchema,
  fromEnv: (env) => ({
    binary: readEnv(env, 'WHISPER_SERVER_BIN'),
    model: readEnv(env, 'WHISPER_MODEL'),
    vadModel: readEnv(env, 'WHISPER_VAD_MODEL'),
    prompt: readEnv(env, 'WHISPER_PROMPT'),
    threads: readEnv(env, 'WHISPER_THREADS'),
  }),
  create: (config) =>
    whisperCppStt(config, {
      launch: (launchConfig) => launchWhisperServer(launchConfig, { children: fileChildRegistry() }),
    }),
});
