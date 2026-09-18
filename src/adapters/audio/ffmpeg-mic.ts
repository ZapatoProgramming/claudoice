import { spawn } from 'node:child_process';
import { PCM_SAMPLE_RATE } from '../../core/audio.js';
import { VoiceError, throwIfAborted } from '../../core/errors.js';
import type { AudioSource } from '../../core/ports.js';

export const DEFAULT_MIC_DEVICE = ':0';

export interface FfmpegMicConfig {
  readonly binary?: string;
  /** Entrada avfoundation: ":0" es el primer micrófono. Lista: ffmpeg -f avfoundation -list_devices true -i "" */
  readonly device?: string;
  readonly sampleRate?: number;
}

export interface FfmpegMicDeps {
  readonly spawn?: typeof spawn;
}

/** Micrófono de macOS vía ffmpeg (avfoundation) → PCM16 mono por stdout. */
export function ffmpegMic(config: FfmpegMicConfig = {}, deps: FfmpegMicDeps = {}): AudioSource {
  const binary = config.binary ?? 'ffmpeg';
  const device = config.device ?? DEFAULT_MIC_DEVICE;
  const sampleRate = config.sampleRate ?? PCM_SAMPLE_RATE;
  const spawnProcess = deps.spawn ?? spawn;

  return {
    async *frames({ signal } = {}) {
      throwIfAborted(signal);

      const child = spawnProcess(
        binary,
        ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'avfoundation', '-i', device,
          '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', 'pipe:1'],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );

      let spawnError: NodeJS.ErrnoException | undefined;
      let stderrTail = '';
      const exited = new Promise<number | null>((resolve) => {
        child.on('error', (error: NodeJS.ErrnoException) => {
          spawnError = error;
          resolve(null);
        });
        child.on('close', (code) => resolve(code));
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1000);
      });

      const stop = () => child.kill('SIGTERM');
      signal?.addEventListener('abort', stop, { once: true });

      try {
        let carry: Buffer = Buffer.alloc(0);
        for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
          const bytes = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
          const usable = bytes.length - (bytes.length % 2);
          carry = bytes.subarray(usable);
          if (usable === 0) continue;

          // Una sola copia en lugar de leer muestra a muestra: el micrófono entrega audio durante toda la sesión.
          // s16le coincide con el orden de bytes nativo de los Mac (arm64 y x86_64).
          const samples = new Int16Array(usable / 2);
          new Uint8Array(samples.buffer).set(bytes.subarray(0, usable));
          yield samples;
        }

        const code = await exited;
        throwIfAborted(signal);
        if (spawnError?.code === 'ENOENT') {
          throw new VoiceError('MIC_UNAVAILABLE', `No encuentro "${binary}". Instálalo con: brew install ffmpeg`, {
            cause: spawnError,
          });
        }
        throw new VoiceError(
          'MIC_UNAVAILABLE',
          `ffmpeg dejó de capturar el micrófono "${device}" (código ${code}). ${stderrTail.trim()}`.trim(),
          { cause: spawnError },
        );
      } finally {
        signal?.removeEventListener('abort', stop);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      }
    },
  };
}
