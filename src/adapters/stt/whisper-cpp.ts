import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { VoiceError, throwIfAborted } from '../../core/errors.js';
import type { SpeechToText } from '../../core/ports.js';
import { defineProvider, readEnv } from '../registry.js';
import { fileChildRegistry } from '../shared/child-registry.js';
import { LOCAL_HOST, launchLocalServer, type LaunchLocalServerDeps, type LocalServer } from '../shared/local-server.js';
import { fileExists, setupHint } from '../shared/paths.js';
import { replyErrorDetail, replyJson, residentServer } from '../shared/resident-server.js';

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
  const exists = deps.fileExists ?? fileExists;

  const server = residentServer({
    name: 'whisper-server',
    launch: async () => {
      if (!(await exists(config.model))) {
        throw new VoiceError(
          'MODEL_MISSING',
          `No encuentro el modelo de Whisper en ${config.model}. ${downloadHint()}`,
        );
      }
      return launch({ ...config, vadModel: await resolveVadModel(config.vadModel, exists) });
    },
    requestTimeoutMs: deps.inferenceTimeoutMs ?? WHISPER_INFERENCE_TIMEOUT_MS,
    fetch: deps.fetch,
  });

  return {
    id: 'whisper-cpp',
    warmUp: () => server.warmUp(),
    release: () => server.release(),

    async transcribe(clip, { signal, language } = {}) {
      throwIfAborted(signal);
      if (clip.mimeType !== 'audio/wav') {
        throw new VoiceError('INVALID_INPUT', `whisper-cpp necesita audio/wav y recibió ${clip.mimeType}.`);
      }

      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(clip.data)], { type: 'audio/wav' }), 'utterance.wav');
      form.append('language', language ?? 'auto');
      form.append('response_format', 'json');
      form.append('no_timestamps', 'true');
      if (config.prompt) form.append('prompt', config.prompt);

      const reply = await server.request('/inference', { method: 'POST', body: form, signal });
      const { text } = replyJson(reply);
      if (!reply.ok || typeof text !== 'string') {
        throw new VoiceError('PROVIDER_FAILED', `whisper-server no pudo transcribir: ${replyErrorDetail(reply)}`);
      }

      return text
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
      installHint: setupHint('instalarlo', 'Instálalo con: brew install whisper-cpp'),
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
  exists: (path: string) => Promise<boolean>,
): Promise<string | undefined> {
  if (configured === undefined) {
    return (await exists(DEFAULT_WHISPER_VAD_MODEL)) ? DEFAULT_WHISPER_VAD_MODEL : undefined;
  }
  if (await exists(configured)) return configured;
  throw new VoiceError(
    'MODEL_MISSING',
    `No encuentro el modelo de VAD en ${configured}. ${downloadHint()}`,
  );
}

function downloadHint(): string {
  return setupHint('descargarlo', 'Descárgalo con: npm run download-model');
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
