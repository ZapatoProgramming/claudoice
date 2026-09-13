import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { MACOS_TINK } from './adapters/audio/afplay-player.js';
import { DEFAULT_MIC_DEVICE } from './adapters/audio/ffmpeg-mic.js';
import { readEnv, type Env } from './adapters/registry.js';
import { VoiceError } from './core/errors.js';

/** Raíz del proyecto, resuelta desde este archivo: el proceso puede arrancar con cualquier cwd. */
export const PROJECT_ROOT = fileURLToPath(new URL('..', import.meta.url));

export function loadDotEnv(path: string = join(PROJECT_ROOT, '.env')): boolean {
  if (!existsSync(path)) return false;
  process.loadEnvFile(path);
  return true;
}

export interface AppConfig {
  readonly stt: string;
  readonly tts: string;
  readonly language: string;
  readonly silenceMs: number;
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
  micDevice: z.string().default(DEFAULT_MIC_DEVICE),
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
