import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { z } from 'zod';
import { MACOS_TINK } from './adapters/audio/afplay-player.js';
import { readEnv, type Env } from './adapters/registry.js';
import { DATA_LAYOUT } from './adapters/shared/paths.js';
import { VoiceError } from './core/errors.js';
import { ASK_MIC_DEVICE } from './core/microphone.js';

export interface DotEnv {
  /**
   * Aplica el .env al entorno si cambió desde la última llamada (la primera siempre lo aplica) y dice si cambió.
   * Quita lo que puso un .env anterior y ya no está. Lo que el entorno tenía al crearse (el shell, la configuración
   * del host) tiene prioridad y no se toca, igual que con `process.loadEnvFile`.
   */
  refresh(): boolean;
}

/**
 * El .env de la raíz del repo o, en el plugin de Claude Code, el de su carpeta de datos. El proceso puede arrancar con
 * cualquier cwd. Se relee al empezar cada conversación: lo que escribe /claudoice:setup vale sin reiniciar el servidor.
 */
export function createDotEnv(path: string = DATA_LAYOUT.envFile, env: Record<string, string | undefined> = process.env): DotEnv {
  const inherited = new Set(Object.keys(env));
  let applied: string[] = [];
  // undefined: aún no se leyó; null: no hay .env.
  let last: string | null | undefined;

  return {
    refresh() {
      const content = existsSync(path) ? readFileSync(path, 'utf8') : null;
      if (content === last) return false;
      last = content;
      for (const key of applied) delete env[key];
      applied = [];
      for (const [key, value] of Object.entries(content === null ? {} : parseEnv(content))) {
        if (inherited.has(key)) continue;
        env[key] = value;
        applied.push(key);
      }
      return true;
    },
  };
}

export interface AppConfig {
  readonly stt: string;
  readonly tts: string;
  readonly language: string;
  readonly silenceMs: number;
  /** `ask` (por defecto): el usuario elige el micrófono al empezar. Si no, la entrada avfoundation fija. */
  readonly micDevice: string;
  /** `null` desactiva la señal sonora. */
  readonly cueSound: string | null;
  /** Tiempo que el modelo sigue cargado tras terminar la voz, por si se retoma en el mismo chat. */
  readonly keepWarmMs: number;
}

const appConfigSchema = z.object({
  stt: z.string().default('whisper-cpp'),
  tts: z.string().default('elevenlabs'),
  language: z.string().default('es'),
  silenceMs: z.coerce
    .number()
    .int()
    .min(300, 'CLAUDOICE_SILENCE_MS debe ser al menos 300')
    .max(10_000, 'CLAUDOICE_SILENCE_MS debe ser como mucho 10000')
    .default(2_000),
  micDevice: z.string().default(ASK_MIC_DEVICE),
  cueSound: z.string().default(MACOS_TINK),
  keepWarmMinutes: z.coerce
    .number()
    .min(0, 'CLAUDOICE_KEEP_WARM_MINUTES debe ser 0 o más')
    .max(120, 'CLAUDOICE_KEEP_WARM_MINUTES debe ser como mucho 120')
    .default(5),
});

export function parseAppConfig(env: Env): AppConfig {
  const parsed = appConfigSchema.safeParse({
    stt: readEnv(env, 'CLAUDOICE_STT'),
    tts: readEnv(env, 'CLAUDOICE_TTS'),
    language: readEnv(env, 'CLAUDOICE_LANGUAGE'),
    silenceMs: readEnv(env, 'CLAUDOICE_SILENCE_MS'),
    micDevice: readEnv(env, 'CLAUDOICE_MIC_DEVICE'),
    cueSound: readEnv(env, 'CLAUDOICE_CUE'),
    keepWarmMinutes: readEnv(env, 'CLAUDOICE_KEEP_WARM_MINUTES'),
  });
  if (!parsed.success) {
    throw new VoiceError('CONFIG_INVALID', `Configuración inválida de Claudoice:\n${z.prettifyError(parsed.error)}`);
  }
  const { cueSound, keepWarmMinutes, ...rest } = parsed.data;
  return {
    ...rest,
    cueSound: cueSound === 'none' ? null : cueSound,
    keepWarmMs: Math.round(keepWarmMinutes * 60_000),
  };
}
