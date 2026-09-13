import { throwIfAborted } from '../../core/errors.js';
import type { AudioPlayer, Cue } from '../../core/ports.js';
import { runProcess, type RunProcess } from '../shared/process.js';
import { extensionForMimeType, withTempFile } from '../shared/temp-file.js';

export const MACOS_TINK = '/System/Library/Sounds/Tink.aiff';

export interface AfplayConfig {
  readonly binary?: string;
  /** Lee la duración de la señal sonora. */
  readonly afinfoBinary?: string;
}

export interface AfplayDeps {
  readonly run?: RunProcess;
}

/** Reproductor nativo de macOS. `play` resuelve al terminar el audio. */
export function afplayPlayer(config: AfplayConfig = {}, deps: AfplayDeps = {}): AudioPlayer {
  const binary = config.binary ?? 'afplay';
  const run = deps.run ?? runProcess;

  return {
    async play(clip, { signal } = {}) {
      throwIfAborted(signal);
      await withTempFile(`clip.${extensionForMimeType(clip.mimeType)}`, clip.data, async (path) => {
        await run(binary, [path], { signal });
      });
    },
  };
}

/** Señal sonora que reproduce un archivo del sistema con afplay. */
export function afplayCue(soundPath: string = MACOS_TINK, config: AfplayConfig = {}, deps: AfplayDeps = {}): Cue {
  const binary = config.binary ?? 'afplay';
  const afinfo = config.afinfoBinary ?? 'afinfo';
  const run = deps.run ?? runProcess;
  let duration: Promise<number | undefined> | undefined;

  return {
    async play({ signal } = {}) {
      await run(binary, [soundPath], { signal });
    },

    durationMs() {
      // Una sola consulta por proceso: el archivo no cambia.
      duration ??= run(afinfo, [soundPath]).then(
        ({ stdout }) => parseDurationMs(stdout),
        () => undefined,
      );
      return duration;
    },
  };
}

/** `afinfo` imprime, entre otras líneas, "estimated duration: 0.564104 sec". */
function parseDurationMs(stdout: string): number | undefined {
  const match = /estimated duration:\s*([\d.]+)\s*sec/.exec(stdout);
  const seconds = match ? Number(match[1]) : Number.NaN;
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : undefined;
}
