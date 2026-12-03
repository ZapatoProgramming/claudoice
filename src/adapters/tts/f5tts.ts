import { z } from 'zod';
import type { TextToSpeech } from '../../core/ports.js';
import { defineProvider, readEnv } from '../registry.js';
import { fileChildRegistry } from '../shared/child-registry.js';
import type { LaunchLocalServerDeps, LocalServer } from '../shared/local-server.js';
import { launchPythonTtsServer, localServerTts, requireVoiceReference } from '../shared/local-tts.js';
import { DEFAULT_REF_AUDIO, DEFAULT_REF_TEXT, PROJECT_PYTHON, fileExists, scriptPath } from '../shared/paths.js';
import { cleanVoiceReference } from '../shared/voice-cleanup.js';

/** El .venv de los datos del usuario, donde se instala f5-tts. */
export const DEFAULT_F5TTS_PYTHON = PROJECT_PYTHON;
export const F5TTS_SERVER_SCRIPT = scriptPath('f5tts-server.py');

/** La voz que se clona: src/voices_references en el repo, voices/ en los datos del plugin. Cada quien pone la suya. */
export const DEFAULT_F5TTS_REF_AUDIO = DEFAULT_REF_AUDIO;
/** Transcripción exacta de ese audio. */
export const DEFAULT_F5TTS_REF_TEXT = DEFAULT_REF_TEXT;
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
  /** Quitar el ruido de fondo de `refAudio` antes de clonarla, para que no se clone con la voz. */
  cleanRefAudio: z.stringbool({ error: 'CLAUDOICE_CLEAN_REF_AUDIO debe ser true o false' }).default(true),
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
  /** Devuelve la copia sin ruido del audio de referencia. */
  readonly cleanVoice?: (audio: string) => Promise<string>;
  readonly synthesisTimeoutMs?: number;
}

/**
 * TTS local con F5-TTS: clona la voz de un audio de referencia. Mantiene un f5tts-server (scripts/f5tts-server.py)
 * con el modelo cargado y le pide cada frase por HTTP, con el mismo ciclo de vida que Kokoro.
 */
export function f5ttsTts(config: F5ttsConfig, deps: F5ttsDeps = {}): TextToSpeech {
  const launch = deps.launch ?? launchF5ttsServer;
  const exists = deps.fileExists ?? fileExists;
  const cleanVoice = deps.cleanVoice ?? cleanVoiceReference;

  return localServerTts({
    id: 'f5tts',
    name: 'f5tts-server',
    launch: async () => {
      await requireVoiceReference(
        'F5-TTS',
        { audio: config.refAudio, audioEnv: 'F5TTS_REF_AUDIO', text: config.refText, textEnv: 'F5TTS_REF_TEXT' },
        exists,
      );
      const refAudio = config.cleanRefAudio ? await cleanVoice(config.refAudio) : config.refAudio;
      return launch({ ...config, refAudio });
    },
    synthesisTimeoutMs: deps.synthesisTimeoutMs ?? F5TTS_SYNTHESIS_TIMEOUT_MS,
    fetch: deps.fetch,
  });
}

/** Arranca f5tts-server en un puerto libre y resuelve cuando el modelo está cargado. */
export function launchF5ttsServer(config: F5ttsConfig, deps: LaunchLocalServerDeps = {}): Promise<LocalServer> {
  return launchPythonTtsServer(
    {
      script: 'f5tts-server.py',
      python: config.python,
      packages: 'f5-tts soundfile',
      pythonEnv: 'F5TTS_PYTHON',
      startupTimeoutMs: F5TTS_STARTUP_TIMEOUT_MS,
      args: [
        '--ref-audio', config.refAudio,
        '--ref-text', config.refText,
        '--model', config.model,
        '--checkpoint', config.checkpoint,
        '--vocab', config.vocab,
        '--speed', String(config.speed),
        '--nfe-step', String(config.nfeStep),
        '--seed', String(config.seed),
      ],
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
    cleanRefAudio: readEnv(env, 'CLAUDOICE_CLEAN_REF_AUDIO'),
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
