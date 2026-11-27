import { existsSync } from 'node:fs';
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

/** Dónde viven los datos del usuario: lo que no se puede perder al actualizar el código. */
export interface DataLayout {
  readonly root: string;
  readonly envFile: string;
  /** El .venv donde se instalan los TTS de Python (kokoro, f5-tts). */
  readonly venv: string;
  /** Audios de referencia de F5-TTS. */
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
    return { root, envFile: join(root, '.env'), venv: join(root, '.venv'), voicesDir: join(root, 'voices') };
  }
  return {
    root: packageRoot,
    envFile: join(packageRoot, '.env'),
    venv: join(packageRoot, '.venv'),
    voicesDir: join(packageRoot, 'src', 'voices_references'),
  };
}

export const DATA_LAYOUT = resolveDataLayout(process.env, PACKAGE_ROOT);

/** Python del .venv de los datos del usuario. */
export const PROJECT_PYTHON = join(DATA_LAYOUT.venv, 'bin', 'python');

/** Cómo crear ese .venv con los paquetes indicados, para los mensajes de error. */
export const venvInstallHint = (packages: string): string =>
  `python3 -m venv "${DATA_LAYOUT.venv}" && "${join(DATA_LAYOUT.venv, 'bin', 'pip')}" install ${packages}`;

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
