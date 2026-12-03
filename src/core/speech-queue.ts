import type { AudioClip } from './audio.js';
import { VoiceError, abortedError, asVoiceError } from './errors.js';
import type { AudioPlayer, TextToSpeech } from './ports.js';
import { splitIdeas } from './ideas.js';
import { DEFAULT_SETTLE_MS } from './speak.js';

/** Un paso que lleva más que esto esperando ya no cuenta lo que Claude está haciendo. */
export const DEFAULT_STEP_MAX_AGE_MS = 8_000;

export type PlaybackOutcome = 'ok' | 'paused';

/** Reproduce una frase con la voz reservada; 'paused' si otro chat la tomó. */
export type PlaybackGuard = (play: (signal: AbortSignal) => Promise<void>) => Promise<PlaybackOutcome>;

export interface SpeechQueueHooks {
  /** Por defecto, reproduce sin reserva. */
  readonly guard?: PlaybackGuard;
  /** La cola se vació tras haber sonado algo (no tras `stop`). */
  readonly onIdle?: (outcome: PlaybackOutcome) => void;
}

export interface SpeechQueueOptions extends SpeechQueueHooks {
  readonly tts: TextToSpeech;
  readonly player: AudioPlayer;
  /** Pausa tras la última frase, para que el micrófono no capte la cola del audio. */
  readonly settleMs?: number;
  readonly stepMaxAgeMs?: number;
  readonly now?: () => number;
  readonly wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface SpeechQueue {
  /** Respuesta: se parte en ideas (una por línea) y nunca se descarta, salvo con `interrupt` o `stop`. */
  say(text: string): void;
  /** Paso de progreso: solo suena si es lo último de la cola y tiene menos de `stepMaxAgeMs`. */
  step(text: string): void;
  /** Termina la frase que suena y descarta todo lo pendiente. */
  interrupt(): void;
  /** Corta ya la frase que suena y descarta todo lo pendiente. */
  stop(): void;
  /** Resuelve con la cola vacía y en silencio (tras `settleMs`), o al abortar `signal`. */
  idle(signal?: AbortSignal): Promise<void>;
  /** El primer error de síntesis o reproducción desde la última llamada; lo devuelve una sola vez. */
  takeError(): VoiceError | undefined;
}

interface Item {
  readonly kind: 'reply' | 'step';
  readonly text: string;
  readonly at: number;
  /** Aborta su síntesis cuando se descarta. */
  readonly controller: AbortController;
  /** Audio pedido por adelantado mientras suena la frase anterior. */
  clip?: Promise<AudioClip>;
}

/**
 * Caso de uso: Claude habla sin esperar a que termine de sonar. Las respuestas se parten en ideas, una por línea;
 * mientras suena una, se genera la siguiente, así la primera palabra llega en cuanto está lista la primera. Los pasos (lo que
 * Claude está haciendo) se descartan en cuanto llega algo más nuevo: nunca cuentan algo que ya pasó.
 */
export function createSpeechQueue(options: SpeechQueueOptions): SpeechQueue {
  const { tts, player } = options;
  const settleMs = options.settleMs ?? DEFAULT_SETTLE_MS;
  const stepMaxAgeMs = options.stepMaxAgeMs ?? DEFAULT_STEP_MAX_AGE_MS;
  const now = options.now ?? Date.now;
  const wait = options.wait ?? delay;
  const guard: PlaybackGuard = options.guard ?? (async (play) => {
    await play(new AbortController().signal);
    return 'ok';
  });

  let items: Item[] = [];
  /** La frase que se está generando o reproduciendo. */
  let current: Item | undefined;
  let running = false;
  let playing = false;
  /** `stop` lo aborta y lo sustituye: corta lo que suena sin afectar a lo que se encole después. */
  let generation = new AbortController();
  let error: VoiceError | undefined;
  let waiters: Array<() => void> = [];

  const drop = (item: Item) => {
    item.controller.abort();
    item.clip?.catch(() => {});
  };

  const fresh = (item: Item) => now() - item.at < stepMaxAgeMs;

  /** Un paso sobrevive solo si es lo último de la cola y aún es reciente. */
  const prune = () => {
    const last = items.at(-1);
    items = items.filter((item) => {
      const keep = item.kind === 'reply' || (item === last && fresh(item));
      if (!keep) drop(item);
      return keep;
    });
  };

  const synthesize = (item: Item): Promise<AudioClip> =>
    asVoiceError('PROVIDER_FAILED', tts.id, () => tts.synthesize(item.text, { signal: item.controller.signal }), item.controller.signal);

  /** Mientras suena una frase, pide la siguiente. Nunca más de una por delante. */
  const prefetch = () => {
    const next = items[0];
    if (!playing || !next || next.clip) return;
    next.clip = synthesize(next);
    next.clip.catch(() => {});
  };

  const remember = (cause: unknown) => {
    if (cause instanceof VoiceError && cause.code === 'ABORTED') return;
    error ??= cause instanceof VoiceError ? cause : new VoiceError('PROVIDER_FAILED', String(cause), { cause });
  };

  const clear = () => {
    for (const item of items) drop(item);
    items = [];
  };

  const enqueue = (kind: Item['kind'], text: string) => {
    // Un paso que aún se genera ya sobra: la respuesta no espera a que termine.
    if (kind === 'reply' && current?.kind === 'step' && !playing) drop(current);
    items.push({ kind, text, at: now(), controller: new AbortController() });
    prune();
    prefetch();
    run();
  };

  const run = () => {
    if (running) return;
    running = true;
    // Un fallo inesperado no puede quedar sin capturar: tumbaría el servidor.
    void drain().catch(remember).finally(() => {
      running = false;
      // Lo que llegó mientras la cola terminaba se reproduce en otra vuelta.
      if (items.length > 0) return run();
      const resolved = waiters;
      waiters = [];
      for (const resolve of resolved) resolve();
    });
  };

  async function drain(): Promise<void> {
    const stopped = generation.signal;
    let outcome: PlaybackOutcome = 'ok';
    let spoke = false;
    while (items.length > 0 && !stopped.aborted) {
      while (items.length > 0 && !stopped.aborted) {
        prune();
        const item = items.shift();
        if (!item) break;
        current = item;
        try {
          const clip = await untilDropped(item.clip ?? synthesize(item), item.controller.signal);
          // Mientras se generaba pudo llegar algo más nuevo, o descartarse todo.
          if (stopped.aborted || item.controller.signal.aborted) continue;
          if (item.kind === 'step' && (items.length > 0 || !fresh(item))) continue;
          playing = true;
          spoke = true;
          prefetch();
          outcome = await guard((signal) =>
            asVoiceError(
              'PLAYBACK_FAILED',
              'Reproducción',
              () => player.play(clip, { signal: AbortSignal.any([signal, stopped]) }),
              AbortSignal.any([signal, stopped]),
            ),
          );
        } catch (cause) {
          if (!stopped.aborted) remember(cause);
        } finally {
          playing = false;
          current = undefined;
        }
        if (outcome === 'paused') {
          clear();
          break;
        }
      }
      if (stopped.aborted || outcome === 'paused') break;
      if (spoke && settleMs > 0) await wait(settleMs, stopped);
    }
    if (!spoke || stopped.aborted) return;
    try {
      options.onIdle?.(outcome);
    } catch (cause) {
      remember(cause);
    }
  }

  return {
    say(text) {
      for (const idea of splitIdeas(text)) enqueue('reply', idea);
    },

    step(text) {
      const trimmed = text.trim();
      if (trimmed !== '') enqueue('step', trimmed);
    },

    interrupt() {
      clear();
      // Lo que aún se genera no ha empezado a sonar: no hay frase que terminar.
      if (current && !playing) drop(current);
    },

    stop() {
      clear();
      if (current) drop(current);
      generation.abort();
      generation = new AbortController();
    },

    idle(signal) {
      if (!running && items.length === 0) return Promise.resolve();
      return new Promise((resolve) => {
        waiters.push(resolve);
        signal?.addEventListener('abort', () => resolve(), { once: true });
      });
    },

    takeError() {
      const taken = error;
      error = undefined;
      return taken;
    },
  };
}

/** El audio de un elemento descartado no se espera: un TTS que ignora la cancelación no retiene la cola. */
function untilDropped<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortedError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortedError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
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
