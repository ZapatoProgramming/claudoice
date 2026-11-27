import { z } from 'zod';
import type { TextToSpeech } from '../../core/ports.js';
import { defineProvider, readEnv } from '../registry.js';
import { fileChildRegistry } from '../shared/child-registry.js';
import { LOCAL_HOST, launchLocalServer, type LaunchLocalServerDeps, type LocalServer } from '../shared/local-server.js';
import { localServerTts } from '../shared/local-tts.js';
import { PROJECT_PYTHON, scriptPath, setupHint, venvInstallHint } from '../shared/paths.js';

/** El .venv de los datos del usuario, donde se instalan kokoro y soundfile. */
export const DEFAULT_KOKORO_PYTHON = PROJECT_PYTHON;
export const KOKORO_SERVER_SCRIPT = scriptPath('kokoro-server.py');

/** Importar torch, cargar el modelo y la voz tarda unos segundos; la primera vez además los descarga. */
export const KOKORO_STARTUP_TIMEOUT_MS = 120_000;
/** Una respuesta de 1–3 frases se genera en pocos segundos: pasado un minuto, el servidor está colgado. */
export const KOKORO_SYNTHESIS_TIMEOUT_MS = 60_000;

export const kokoroConfigSchema = z
  .object({
    /** Intérprete de Python con kokoro y soundfile instalados. */
    python: z.string().min(1).default(DEFAULT_KOKORO_PYTHON),
    /**
     * Idioma de Kokoro: 'e' español, 'a' inglés americano, 'b' inglés británico… Por defecto, la primera letra de la
     * voz (em_santa → 'e', af_heart → 'a'): así cambiar de voz, incluso de idioma, es tocar solo KOKORO_VOICE.
     */
    langCode: z.string().min(1).optional(),
    /** Voces en español: ef_dora, em_alex, em_santa. */
    voice: z.string().min(1).default('em_santa'),
    speed: z.coerce
      .number()
      .positive('KOKORO_SPEED debe ser mayor que 0')
      .max(4, 'KOKORO_SPEED debe ser como mucho 4')
      .default(1),
  })
  .transform(({ langCode, ...config }) => ({ ...config, langCode: langCode ?? config.voice.charAt(0) }));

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
  return localServerTts({
    id: 'kokoro',
    name: 'kokoro-server',
    launch: () => launch(config),
    synthesisTimeoutMs: deps.synthesisTimeoutMs ?? KOKORO_SYNTHESIS_TIMEOUT_MS,
    fetch: deps.fetch,
  });
}

/** Arranca kokoro-server en un puerto libre y resuelve cuando el modelo y la voz están cargados. */
export function launchKokoroServer(config: KokoroConfig, deps: LaunchLocalServerDeps = {}): Promise<LocalServer> {
  return launchLocalServer(
    {
      name: 'kokoro-server',
      binary: config.python,
      installHint: `${setupHint('instalarlo', `Crea el entorno con: ${venvInstallHint('kokoro soundfile')}`)}, o indica otro intérprete en KOKORO_PYTHON.`,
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
