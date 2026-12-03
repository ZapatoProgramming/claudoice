import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { VoiceError, messageOf } from '../../core/errors.js';
import { fileExists, scriptPath, setupHint } from './paths.js';
import { ProcessFailedError, runProcess, type RunProcess } from './process.js';

/**
 * Modelo de RNNoise para voz grabada con ruido de grabación: "somnolent-hogwash" de Gregor Richards
 * (github.com/GregorR/rnnoise-models), que según su autor no está sujeto a copyright.
 */
export const DENOISE_MODEL = scriptPath('rnnoise-sh.rnnn');

/** Copias limpias de las voces de referencia. Se nombran por el contenido del original: si cambia, se genera otra. */
export const DEFAULT_CLEAN_VOICES_DIR = join(homedir(), '.cache', 'claudoice', 'voices');

/**
 * Un paso alto suave a 60 Hz quita el retumbe (aire o golpes en el micrófono) sin tocar los graves de la voz, y RNNoise
 * el ruido de fondo. El modelo se nombra sin ruta: ffmpeg se ejecuta en su carpeta, porque una ruta dentro de un
 * filtro exige escapar ":" y otros caracteres. Cambiar el filtro cambia el nombre de las copias y las regenera.
 */
export const CLEANUP_FILTER = `highpass=f=60,arnndn=m=${basename(DENOISE_MODEL)}`;

/** F5-TTS y Qwen3-TTS trabajan a 24 kHz mono: así no remuestrean la referencia. */
const CLEAN_SAMPLE_RATE = 24_000;

export interface CleanVoiceReferenceDeps {
  readonly run?: RunProcess;
  readonly binary?: string;
  readonly cacheDir?: string;
}

/**
 * Devuelve una copia del audio de referencia sin ruido de fondo, para que el TTS no lo clone junto con la voz.
 * El original no se toca. La copia se reutiliza mientras el original no cambie.
 */
export async function cleanVoiceReference(audio: string, deps: CleanVoiceReferenceDeps = {}): Promise<string> {
  const run = deps.run ?? runProcess;
  const binary = deps.binary ?? 'ffmpeg';
  const cacheDir = deps.cacheDir ?? DEFAULT_CLEAN_VOICES_DIR;

  const source = resolve(audio);
  const hash = createHash('sha256')
    .update(CLEANUP_FILTER)
    .update(await readFile(source))
    .digest('hex')
    .slice(0, 16);
  const cleaned = join(cacheDir, `${hash}.wav`);
  if (await fileExists(cleaned)) return cleaned;

  await mkdir(cacheDir, { recursive: true });
  // Se escribe aparte y se renombra: una copia a medias nunca se toma por buena.
  const partial = join(cacheDir, `${hash}.${process.pid}.partial.wav`);
  try {
    await run(
      binary,
      ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', source, '-af', CLEANUP_FILTER,
        '-ac', '1', '-ar', String(CLEAN_SAMPLE_RATE), '-c:a', 'pcm_s16le', partial],
      { cwd: dirname(DENOISE_MODEL) },
    );
    await rename(partial, cleaned);
  } catch (error) {
    await rm(partial, { force: true });
    if (error instanceof ProcessFailedError && error.notFound) {
      throw new VoiceError(
        'PROVIDER_FAILED',
        `No encuentro "${binary}" para limpiar el audio de referencia. ${setupHint('instalarlo', 'Instálalo con: brew install ffmpeg')}.`,
        { cause: error },
      );
    }
    throw new VoiceError(
      'CONFIG_INVALID',
      `No pude limpiar el ruido del audio de referencia ${source} (${messageOf(error).trim()}). Usa un audio válido o pon CLAUDOICE_CLEAN_REF_AUDIO=false para usarlo tal cual.`,
      { cause: error },
    );
  }
  return cleaned;
}
