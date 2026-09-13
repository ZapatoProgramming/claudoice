import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Crea un directorio temporal con `fileName` (opcionalmente con contenido), ejecuta `task` y lo borra siempre. */
export async function withTempFile<T>(
  fileName: string,
  contents: Uint8Array | undefined,
  task: (path: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'claudoice-'));
  const path = join(dir, fileName);
  try {
    if (contents) await writeFile(path, contents);
    return await task(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/ogg': 'ogg',
};

export function extensionForMimeType(mimeType: string): string {
  return EXTENSIONS[mimeType.split(';')[0]!.trim().toLowerCase()] ?? 'bin';
}
