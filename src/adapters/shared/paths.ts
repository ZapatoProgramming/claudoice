import { existsSync, readFileSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readEnv, type Env } from '../registry.js';

/**
 * Sube desde `start` hasta la primera carpeta con package.json. Desde src/ o dist/ es la raíz del repo; el servidor
 * empaquetado del plugin de Claude Code lleva su propio package.json junto a scripts/. Sin ninguno, devuelve `start`.
 */
export function findPackageRoot(start: string, exists: (path: string) => boolean = existsSync): string {
  for (let dir = start; ; dir = dirname(dir)) {
    if (exists(join(dir, 'package.json'))) return dir;
    if (dirname(dir) === dir) return start;
  }
}

/** Raíz del paquete, donde está scripts/. Se resuelve igual desde src/, dist/ o el servidor empaquetado. */
export const PACKAGE_ROOT = findPackageRoot(dirname(fileURLToPath(import.meta.url)));

/**
 * Versión del paquete según su package.json, o undefined si no se puede leer. Desde src/ o dist/ es la del repo;
 * el servidor empaquetado lleva un package.json con la misma (lo escribe scripts/bundle-plugin.mjs).
 */
export function readPackageVersion(
  root: string,
  read: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): string | undefined {
  try {
    const { version } = JSON.parse(read(join(root, 'package.json'))) as { version?: unknown };
    return typeof version === 'string' && version ? version : undefined;
  } catch {
    return undefined;
  }
}

export const PACKAGE_VERSION = readPackageVersion(PACKAGE_ROOT);

/** Dónde viven los datos del usuario: lo que no se puede perder al actualizar el código. */
export interface DataLayout {
  /** Los datos son los del plugin de Claude Code (CLAUDOICE_DATA_DIR), no los del repo. */
  readonly plugin: boolean;
  readonly root: string;
  readonly envFile: string;
  /** El .venv donde se instalan los TTS de Python (kokoro, f5-tts). */
  readonly venv: string;
  /** Audios de referencia de las voces que se clonan (F5-TTS, Qwen3-TTS). */
  readonly voicesDir: string;
}

/**
 * El plugin de Claude Code pasa en CLAUDOICE_DATA_DIR su carpeta persistente (${CLAUDE_PLUGIN_DATA}): la del plugin
 * se sustituye en cada actualización. Sin esa variable, como al trabajar en el repo, todo sigue en la raíz del paquete.
 */
export function resolveDataLayout(env: Env, packageRoot: string): DataLayout {
  const dataDir = readEnv(env, 'CLAUDOICE_DATA_DIR');
  // Un host que no sustituye ${CLAUDE_PLUGIN_DATA} lo pasa tal cual: mejor el layout del repo que una carpeta con ese nombre.
  if (dataDir && !dataDir.includes('${')) {
    const root = resolve(dataDir);
    return { plugin: true, root, envFile: join(root, '.env'), venv: join(root, '.venv'), voicesDir: join(root, 'voices') };
  }
  return {
    plugin: false,
    root: packageRoot,
    envFile: join(packageRoot, '.env'),
    venv: join(packageRoot, '.venv'),
    voicesDir: join(packageRoot, 'src', 'voices_references'),
  };
}

export const DATA_LAYOUT = resolveDataLayout(process.env, PACKAGE_ROOT);

/**
 * Voz que clonan F5-TTS y Qwen3-TTS (5–12 s, una sola persona, sin música ni ruido) y su transcripción exacta.
 * Claudoice no trae ninguna: cada quien pone la suya, o una que tenga permiso para usar. Nunca se versiona.
 */
export const DEFAULT_REF_AUDIO = join(DATA_LAYOUT.voicesDir, 'ref_5s.wav');
export const DEFAULT_REF_TEXT = join(DATA_LAYOUT.voicesDir, 'ref_5s.txt');

/** Python del .venv de los datos del usuario. */
export const PROJECT_PYTHON = join(DATA_LAYOUT.venv, 'bin', 'python');

/**
 * Cómo crear ese .venv con los paquetes indicados, para los mensajes de error. kokoro exige Python 3.10–3.12:
 * el python3 de macOS es 3.9 y el de Homebrew, más nuevo de la cuenta.
 */
export const venvInstallHint = (packages: string): string =>
  `python3.12 -m venv "${DATA_LAYOUT.venv}" && "${join(DATA_LAYOUT.venv, 'bin', 'pip')}" install ${packages}`;

/**
 * Cómo arreglar lo que falta, para los mensajes de error. Quien instaló el plugin no tiene el repo ni npm:
 * lo arregla /claudoice:setup. Desde el código, `repoFix`. Sin punto final, para que quien llama lo continúe.
 */
export const setupHint = (action: string, repoFix: string, layout: DataLayout = DATA_LAYOUT): string =>
  layout.plugin ? `Escribe /claudoice:setup para ${action}` : repoFix;

/** Ruta de un script de scripts/. */
export const scriptPath = (name: string): string => join(PACKAGE_ROOT, 'scripts', name);

export async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
