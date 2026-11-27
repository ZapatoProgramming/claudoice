import { join } from 'node:path';
import { z } from 'zod';
import { VoiceError } from '../../core/errors.js';
import type { TextToSpeech } from '../../core/ports.js';
import { defineProvider, readEnv } from '../registry.js';
import { fileChildRegistry } from '../shared/child-registry.js';
import { LOCAL_HOST, launchLocalServer, type LaunchLocalServerDeps, type LocalServer } from '../shared/local-server.js';
import { localServerTts } from '../shared/local-tts.js';
import { DATA_LAYOUT, PROJECT_PYTHON, fileExists, scriptPath, setupHint, venvInstallHint } from '../shared/paths.js';

/** El .venv de los datos del usuario, donde se instala f5-tts. */
export const DEFAULT_F5TTS_PYTHON = PROJECT_PYTHON;
export const F5TTS_SERVER_SCRIPT = scriptPath('f5tts-server.py');

/** src/voices_references en el repo; voices/ en la carpeta de datos del plugin. */
const VOICE_REFERENCES_DIR = DATA_LAYOUT.voicesDir;
/** Audio de referencia de la voz que se clona (idealmente 5–12 s, una sola persona, sin música ni ruido). */
export const DEFAULT_F5TTS_REF_AUDIO = join(VOICE_REFERENCES_DIR, 'ref_5s.wav');
/** Transcripción exacta de ese audio. */
export const DEFAULT_F5TTS_REF_TEXT = join(VOICE_REFERENCES_DIR, 'ref_5s.txt');
/** Checkpoint de F5-TTS afinado en español. */
export const DEFAULT_F5TTS_CHECKPOINT = 'hf://jpgallegoar/F5-Spanish/model_1250000.safetensors';
export const DEFAULT_F5TTS_VOCAB = 'hf://jpgallegoar/F5-Spanish/vocab.txt';

/** Importar torch y cargar el modelo y el vocoder tarda; la primera vez además descarga ~1,4 GB. */
export const F5TTS_STARTUP_TIMEOUT_MS = 300_000;
/** F5-TTS es bastante más lento que Kokoro, sobre todo sin GPU: se le da el doble de margen por frase. */
export const F5TTS_SYNTHESIS_TIMEOUT_MS = 120_000;

export const f5ttsConfigSchema = z.object({
  /** Intérprete de Python con f5-tts instalado. */
  python: z.string().min(1).default(DEFAULT_F5TTS_PYTHON),
  refAudio: z.string().min(1).default(DEFAULT_F5TTS_REF_AUDIO),
  /** Archivo de texto con la transcripción exacta de `refAudio`. */
  refText: z.string().min(1).default(DEFAULT_F5TTS_REF_TEXT),
  /** Arquitectura del checkpoint (un config de f5_tts/configs). F5-Spanish usa F5TTS_Base. */
  model: z.string().min(1).default('F5TTS_Base'),
  /** Ruta local o hf://usuario/repo/archivo. */
  checkpoint: z.string().min(1).default(DEFAULT_F5TTS_CHECKPOINT),
  vocab: z.string().min(1).default(DEFAULT_F5TTS_VOCAB),
  speed: z.coerce
    .number()
    .positive('F5TTS_SPEED debe ser mayor que 0')
    .max(2, 'F5TTS_SPEED debe ser como mucho 2')
    .default(1),
  /** Pasos de inferencia: menos es más rápido y algo menos natural. */
  nfeStep: z.coerce
    .number()
    .int('F5TTS_NFE_STEP debe ser un entero')
    .min(4, 'F5TTS_NFE_STEP debe ser al menos 4')
    .max(64, 'F5TTS_NFE_STEP debe ser como mucho 64')
    .default(16),
  /** Semilla fija: el timbre no cambia de una frase a otra. */
  seed: z.coerce.number().int('F5TTS_SEED debe ser un entero').min(0, 'F5TTS_SEED debe ser 0 o más').default(1234),
});

export type F5ttsConfig = z.infer<typeof f5ttsConfigSchema>;

export type LaunchF5ttsServer = (config: F5ttsConfig) => Promise<LocalServer>;

export interface F5ttsDeps {
  readonly launch?: LaunchF5ttsServer;
  readonly fetch?: typeof fetch;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly synthesisTimeoutMs?: number;
}

/**
 * TTS local con F5-TTS: clona la voz de un audio de referencia. Mantiene un f5tts-server (scripts/f5tts-server.py)
 * con el modelo cargado y le pide cada frase por HTTP, con el mismo ciclo de vida que Kokoro.
 */
export function f5ttsTts(config: F5ttsConfig, deps: F5ttsDeps = {}): TextToSpeech {
  const launch = deps.launch ?? launchF5ttsServer;
  const exists = deps.fileExists ?? fileExists;

  return localServerTts({
    id: 'f5tts',
    name: 'f5tts-server',
    // Sin la referencia, el servidor cargaría el modelo durante minutos para después fallar.
    launch: async () => {
      await requireFile(exists, config.refAudio, 'el audio de referencia', 'F5TTS_REF_AUDIO');
      await requireFile(exists, config.refText, 'la transcripción de referencia', 'F5TTS_REF_TEXT');
      return launch(config);
    },
    synthesisTimeoutMs: deps.synthesisTimeoutMs ?? F5TTS_SYNTHESIS_TIMEOUT_MS,
    fetch: deps.fetch,
  });
}

async function requireFile(
  exists: (path: string) => Promise<boolean>,
  path: string,
  what: string,
  envKey: string,
): Promise<void> {
  if (await exists(path)) return;
  throw new VoiceError('CONFIG_INVALID', `No encuentro ${what} de F5-TTS en ${path}. Indica otra ruta en ${envKey}.`);
}

/** Arranca f5tts-server en un puerto libre y resuelve cuando el modelo está cargado. */
export function launchF5ttsServer(config: F5ttsConfig, deps: LaunchLocalServerDeps = {}): Promise<LocalServer> {
  return launchLocalServer(
    {
      name: 'f5tts-server',
      binary: config.python,
      installHint: `${setupHint('instalarlo', `Crea el entorno con: ${venvInstallHint('f5-tts soundfile')}`)}, o indica otro intérprete en F5TTS_PYTHON.`,
      startupTimeoutMs: F5TTS_STARTUP_TIMEOUT_MS,
      args: (port) => [
        F5TTS_SERVER_SCRIPT,
        '--host', LOCAL_HOST,
        '--port', String(port),
        '--ref-audio', config.refAudio,
        '--ref-text', config.refText,
        '--model', config.model,
        '--checkpoint', config.checkpoint,
        '--vocab', config.vocab,
        '--speed', String(config.speed),
        '--nfe-step', String(config.nfeStep),
        '--seed', String(config.seed),
      ],
      // Como con Kokoro: el Python de macOS puede reescribir argv[0].
      signature: (port) => ['f5tts-server.py', `--port ${port}`],
    },
    deps,
  );
}

export const f5tts = defineProvider({
  kind: 'tts',
  id: 'f5tts',
  description: 'F5-TTS local que clona la voz de un audio de referencia (f5tts-server con el modelo cargado mientras la voz está activa). Gratis y offline.',
  configSchema: f5ttsConfigSchema,
  fromEnv: (env) => ({
    python: readEnv(env, 'F5TTS_PYTHON'),
    refAudio: readEnv(env, 'F5TTS_REF_AUDIO'),
    refText: readEnv(env, 'F5TTS_REF_TEXT'),
    model: readEnv(env, 'F5TTS_MODEL'),
    checkpoint: readEnv(env, 'F5TTS_CHECKPOINT'),
    vocab: readEnv(env, 'F5TTS_VOCAB'),
    speed: readEnv(env, 'F5TTS_SPEED'),
    nfeStep: readEnv(env, 'F5TTS_NFE_STEP'),
    seed: readEnv(env, 'F5TTS_SEED'),
  }),
  create: (config) =>
    f5ttsTts(config, {
      launch: (launchConfig) => launchF5ttsServer(launchConfig, { children: fileChildRegistry() }),
    }),
});
