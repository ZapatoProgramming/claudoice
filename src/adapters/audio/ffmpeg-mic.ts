import { spawn } from 'node:child_process';
import { PCM_SAMPLE_RATE } from '../../core/audio.js';
import { VoiceError, throwIfAborted } from '../../core/errors.js';
import type { AudioSource } from '../../core/ports.js';
import { setupHint } from '../shared/paths.js';

/**
 * ":default" delega la elección en macOS: el micrófono que el usuario tiene puesto en Ajustes del Sistema.
 * Un índice es posicional, y un dispositivo virtual nuevo (Teams, OBS...) se coloca en :0 y desplaza al resto:
 * la captura sigue funcionando pero entrega silencio absoluto.
 */
export const DEFAULT_MIC_DEVICE = ':default';

/**
 * Sin audio durante este tiempo, el micrófono se da por perdido. Con un dispositivo que se desconecta (unos auriculares
 * Bluetooth), avfoundation deja de entregar audio sin que ffmpeg termine: la escucha esperaría para siempre.
 */
export const DEFAULT_MIC_STALL_MS = 5_000;

export interface FfmpegMicConfig {
  readonly binary?: string;
  /**
   * Entrada avfoundation: ":default" es el micrófono del sistema. Lista: ffmpeg -f avfoundation -list_devices true -i ""
   * Una función se consulta cada vez que se abre el micrófono: así se cambia de micrófono sin recomponer la fuente.
   */
  readonly device?: string | (() => string);
  readonly sampleRate?: number;
  /** Ver `DEFAULT_MIC_STALL_MS`. Solo cuenta desde el primer audio: el permiso de micrófono puede tardar en concederse. */
  readonly stallMs?: number;
}

/** `-i` de avfoundation para un micrófono por su nombre (sin vídeo: empieza por ":"). */
export const avfoundationAudioDevice = (name: string) => `:${name}`;

export interface FfmpegMicDeps {
  readonly spawn?: typeof spawn;
}

/** Micrófono de macOS vía ffmpeg (avfoundation) → PCM16 mono por stdout. */
export function ffmpegMic(config: FfmpegMicConfig = {}, deps: FfmpegMicDeps = {}): AudioSource {
  const binary = config.binary ?? 'ffmpeg';
  const sampleRate = config.sampleRate ?? PCM_SAMPLE_RATE;
  const stallMs = config.stallMs ?? DEFAULT_MIC_STALL_MS;
  const spawnProcess = deps.spawn ?? spawn;

  return {
    async *frames({ signal } = {}) {
      throwIfAborted(signal);
      const device = (typeof config.device === 'function' ? config.device() : config.device) ?? DEFAULT_MIC_DEVICE;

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

      let stalled = false;
      let stallTimer: ReturnType<typeof setTimeout> | undefined;
      const watchStall = () => {
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
          stalled = true;
          stop();
        }, stallMs);
      };

      try {
        let carry: Buffer = Buffer.alloc(0);
        for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
          watchStall();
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
        if (stalled) {
          throw new VoiceError(
            'MIC_UNAVAILABLE',
            `El micrófono "${device}" dejó de enviar audio durante ${Math.round(stallMs / 1000)} s: puede que se haya desconectado.`,
          );
        }
        if (spawnError?.code === 'ENOENT') {
          throw new VoiceError(
            'MIC_UNAVAILABLE',
            `No encuentro "${binary}". ${setupHint('instalarlo', 'Instálalo con: brew install ffmpeg')}`,
            { cause: spawnError },
          );
        }
        throw new VoiceError(
          'MIC_UNAVAILABLE',
          `ffmpeg dejó de capturar el micrófono "${device}" (código ${code}). ${stderrTail.trim()}`.trim(),
          { cause: spawnError },
        );
      } finally {
        clearTimeout(stallTimer);
        signal?.removeEventListener('abort', stop);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      }
    },
  };
}

export interface AvfoundationInput {
  readonly index: number;
  readonly name: string;
}

/** `[AVFoundation indev @ 0x…] [1] Micrófono de MacBook Air` */
const DEVICE_LINE = /^\[AVFoundation indev @ [^\]]+\]\s+\[(\d+)\]\s+(.+?)\s*$/;
const AUDIO_HEADER = /AVFoundation audio devices:/;
const VIDEO_HEADER = /AVFoundation video devices:/;

/**
 * Entradas de audio que ve avfoundation. Diagnóstico, no captura: nunca hace fallar la escucha,
 * así que un ffmpeg ausente o un formato de lista distinto devuelven una lista vacía.
 */
export async function listAvfoundationInputs(
  config: Pick<FfmpegMicConfig, 'binary'> = {},
  deps: FfmpegMicDeps = {},
): Promise<AvfoundationInput[]> {
  const spawnProcess = deps.spawn ?? spawn;
  // ffmpeg imprime la lista por stderr y termina con error: no hay entrada que abrir.
  const stderr = await new Promise<string>((resolve) => {
    let text = '';
    try {
      const child = spawnProcess(
        config.binary ?? 'ffmpeg',
        ['-hide_banner', '-nostdin', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      child.on('error', () => resolve(''));
      child.stderr?.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8');
      });
      child.on('close', () => resolve(text));
    } catch {
      resolve('');
    }
  });

  const inputs: AvfoundationInput[] = [];
  let inAudio = false;
  for (const line of stderr.split('\n')) {
    if (AUDIO_HEADER.test(line)) {
      inAudio = true;
      continue;
    }
    if (VIDEO_HEADER.test(line)) {
      inAudio = false;
      continue;
    }
    const match = inAudio ? DEVICE_LINE.exec(line) : null;
    if (match) inputs.push({ index: Number(match[1]), name: match[2]! });
  }
  return inputs;
}

/** Qué está grabando Claudoice y qué más hay disponible: el texto que acompaña a un micrófono mudo. */
export async function describeMicInput(
  device: string,
  config: Pick<FfmpegMicConfig, 'binary'> = {},
  deps: FfmpegMicDeps = {},
): Promise<string> {
  const inputs = await listAvfoundationInputs(config, deps);
  const listed = inputs.map(({ index, name }) => `[${index}] ${name}`).join(', ');
  const detected = listed ? `Entradas detectadas: ${listed}.` : 'No he podido listar las entradas de audio.';
  return `Claudoice graba de "${device}". ${detected}`;
}
