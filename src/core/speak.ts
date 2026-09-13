import { VoiceError, asVoiceError, throwIfAborted } from './errors.js';
import type { AudioPlayer, CallOptions, TextToSpeech } from './ports.js';

export const DEFAULT_SETTLE_MS = 100;

export interface SpeakOptions {
  readonly tts: TextToSpeech;
  readonly player: AudioPlayer;
  /** Pausa tras reproducir, para que el micrófono no capte la cola del audio. */
  readonly settleMs?: number;
  readonly wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface SpeakRequest extends CallOptions {
  readonly text: string;
}

export type Speak = (request: SpeakRequest) => Promise<void>;

/** Caso de uso: sintetizar el texto y reproducirlo hasta el final. */
export function createSpeak(options: SpeakOptions): Speak {
  const settleMs = options.settleMs ?? DEFAULT_SETTLE_MS;
  const wait = options.wait ?? delay;

  return async ({ text, signal }) => {
    const trimmed = text.trim();
    if (trimmed === '') throw new VoiceError('INVALID_INPUT', 'No hay texto que decir.');
    throwIfAborted(signal);

    const clip = await asVoiceError(
      'PROVIDER_FAILED',
      options.tts.id,
      () => options.tts.synthesize(trimmed, { signal }),
      signal,
    );
    await asVoiceError('PLAYBACK_FAILED', 'Reproducción', () => options.player.play(clip, { signal }), signal);
    if (settleMs > 0) await wait(settleMs, signal);
  };
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
