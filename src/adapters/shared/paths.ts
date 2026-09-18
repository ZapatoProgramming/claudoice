import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Raíz del paquete; se resuelve igual desde src/ que desde dist/. */
export const PACKAGE_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** El .venv del proyecto, donde se instalan los TTS de Python (kokoro, f5-tts). */
export const PROJECT_PYTHON = join(PACKAGE_ROOT, '.venv', 'bin', 'python');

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
