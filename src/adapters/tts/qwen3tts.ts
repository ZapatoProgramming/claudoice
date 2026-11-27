import { z } from 'zod';
import { VoiceError } from '../../core/errors.js';
import type { TextToSpeech } from '../../core/ports.js';
import { defineProvider, readEnv } from '../registry.js';
import { fileChildRegistry } from '../shared/child-registry.js';
import { LOCAL_HOST, launchLocalServer, type LaunchLocalServerDeps, type LocalServer } from '../shared/local-server.js';
import { localServerTts } from '../shared/local-tts.js';
import {
  DEFAULT_REF_AUDIO,
  DEFAULT_REF_TEXT,
  PROJECT_PYTHON,
  fileExists,
  scriptPath,
  setupHint,
  venvInstallHint,
} from '../shared/paths.js';

/** El .venv de los datos del usuario, donde se instala mlx-audio. */
export const DEFAULT_QWEN3TTS_PYTHON = PROJECT_PYTHON;
export const QWEN3TTS_SERVER_SCRIPT = scriptPath('qwen3tts-server.py');
/** La misma referencia que F5-TTS: cada quien pone la suya en voices/. */
export const DEFAULT_QWEN3TTS_REF_AUDIO = DEFAULT_REF_AUDIO;
export const DEFAULT_QWEN3TTS_REF_TEXT = DEFAULT_REF_TEXT;
/**
 * Variante Base (la que clona una voz) de 1,7B, cuantizada a 8 bits para MLX. Medido en un M4 con 16 GB:
 * ~1 s hasta el primer audio y algo más rápido que tiempo real; la de bf16 suena casi igual y no llega a tiempo real.
 */
export const DEFAULT_QWEN3TTS_MODEL = 'mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit';

/** Importar MLX y cargar el modelo tarda; la primera vez además descarga ~2 GB. */
export const QWEN3TTS_STARTUP_TIMEOUT_MS = 300_000;
/** Una respuesta larga tarda casi lo que dura: se le da el mismo margen que a F5-TTS. */
export const QWEN3TTS_SYNTHESIS_TIMEOUT_MS = 120_000;

export const qwen3ttsConfigSchema = z.object({
  /** Intérprete de Python con mlx-audio instalado. */
  python: z.string().min(1).default(DEFAULT_QWEN3TTS_PYTHON),
  refAudio: z.string().min(1).default(DEFAULT_QWEN3TTS_REF_AUDIO),
  /** Archivo de texto con la transcripción exacta de `refAudio`. */
  refText: z.string().min(1).default(DEFAULT_QWEN3TTS_REF_TEXT),
  /** Un modelo Base de mlx-community (solo los Base clonan una voz). */
  model: z.string().min(1).default(DEFAULT_QWEN3TTS_MODEL),
  /** Idioma de Qwen3-TTS en inglés ("spanish", "english"…) o "auto". */
  language: z
    .string()
    .min(1)
    .transform((value) => value.toLowerCase())
    .default('spanish'),
  /** Más baja, más estable de una frase a otra; más alta, más expresiva. */
  temperature: z.coerce
    .number()
    .positive('QWEN3TTS_TEMPERATURE debe ser mayor que 0')
    .max(2, 'QWEN3TTS_TEMPERATURE debe ser como mucho 2')
    .default(0.9),
});

export type Qwen3ttsConfig = z.infer<typeof qwen3ttsConfigSchema>;

export type LaunchQwen3ttsServer = (config: Qwen3ttsConfig) => Promise<LocalServer>;

export interface Qwen3ttsDeps {
  readonly launch?: LaunchQwen3ttsServer;
  readonly fetch?: typeof fetch;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly synthesisTimeoutMs?: number;
}

/**
 * TTS local con Qwen3-TTS (MLX, solo Apple Silicon): clona la voz de un audio de referencia y su transcripción.
 * Mantiene un qwen3tts-server (scripts/qwen3tts-server.py) con el modelo cargado, con el mismo ciclo de vida que Kokoro.
 */
export function qwen3ttsTts(config: Qwen3ttsConfig, deps: Qwen3ttsDeps = {}): TextToSpeech {
  const launch = deps.launch ?? launchQwen3ttsServer;
  const exists = deps.fileExists ?? fileExists;

  return localServerTts({
    id: 'qwen3tts',
    name: 'qwen3tts-server',
    // Sin la referencia, el servidor cargaría el modelo para después fallar.
    launch: async () => {
      await requireFile(exists, config.refAudio, 'el audio de referencia', 'QWEN3TTS_REF_AUDIO');
      await requireFile(exists, config.refText, 'la transcripción de referencia', 'QWEN3TTS_REF_TEXT');
      return launch(config);
    },
    synthesisTimeoutMs: deps.synthesisTimeoutMs ?? QWEN3TTS_SYNTHESIS_TIMEOUT_MS,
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
  throw new VoiceError(
    'CONFIG_INVALID',
    `No encuentro ${what} de Qwen3-TTS en ${path}. Pon ahí la tuya (una voz que sea tuya o que tengas permiso para usar) o indica otra ruta en ${envKey}.`,
  );
}

/** Arranca qwen3tts-server en un puerto libre y resuelve cuando el modelo está cargado. */
export function launchQwen3ttsServer(config: Qwen3ttsConfig, deps: LaunchLocalServerDeps = {}): Promise<LocalServer> {
  return launchLocalServer(
    {
      name: 'qwen3tts-server',
      binary: config.python,
      installHint: `${setupHint('instalarlo', `Crea el entorno con: ${venvInstallHint('mlx-audio soundfile')}`)}, o indica otro intérprete en QWEN3TTS_PYTHON.`,
      startupTimeoutMs: QWEN3TTS_STARTUP_TIMEOUT_MS,
      args: (port) => [
        QWEN3TTS_SERVER_SCRIPT,
        '--host', LOCAL_HOST,
        '--port', String(port),
        '--ref-audio', config.refAudio,
        '--ref-text', config.refText,
        '--model', config.model,
        '--language', config.language,
        '--temperature', String(config.temperature),
      ],
      // Como con Kokoro: el Python de macOS puede reescribir argv[0].
      signature: (port) => ['qwen3tts-server.py', `--port ${port}`],
    },
    deps,
  );
}

export const qwen3tts = defineProvider({
  kind: 'tts',
  id: 'qwen3tts',
  description:
    'Qwen3-TTS local (MLX, Apple Silicon) que clona la voz de un audio de referencia (qwen3tts-server con el modelo cargado mientras la voz está activa). Gratis y offline.',
  configSchema: qwen3ttsConfigSchema,
  fromEnv: (env) => ({
    python: readEnv(env, 'QWEN3TTS_PYTHON'),
    refAudio: readEnv(env, 'QWEN3TTS_REF_AUDIO'),
    refText: readEnv(env, 'QWEN3TTS_REF_TEXT'),
    model: readEnv(env, 'QWEN3TTS_MODEL'),
    language: readEnv(env, 'QWEN3TTS_LANGUAGE'),
    temperature: readEnv(env, 'QWEN3TTS_TEMPERATURE'),
  }),
  create: (config) =>
    qwen3ttsTts(config, {
      launch: (launchConfig) => launchQwen3ttsServer(launchConfig, { children: fileChildRegistry() }),
    }),
});
