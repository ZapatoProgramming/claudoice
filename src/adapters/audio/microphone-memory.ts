import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { MicrophoneMemory } from '../../core/microphone.js';

/** Junto a la reserva de voz: el micrófono es del equipo, no de un proyecto ni de una instalación del plugin. */
export const DEFAULT_MICROPHONE_MEMORY_PATH = join(homedir(), '.cache', 'claudoice', 'microphone');

/**
 * Recuerda el último micrófono elegido en un archivo de texto con su nombre. Es solo una recomendación:
 * si no se puede leer o escribir, se sigue sin ella.
 */
export function fileMicrophoneMemory(path: string = DEFAULT_MICROPHONE_MEMORY_PATH): MicrophoneMemory {
  return {
    load() {
      try {
        return readFileSync(path, 'utf8').trim() || undefined;
      } catch {
        return undefined;
      }
    },
    save(name) {
      try {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, `${name}\n`);
      } catch {
        // Sin memoria, la siguiente conversación pregunta sin recomendar ninguno.
      }
    },
  };
}
