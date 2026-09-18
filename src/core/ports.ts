import type { AudioClip } from './audio.js';

/**
 * Puertos: el contrato que implementa cualquier proveedor.
 * Un adaptador solo traduce entre estos tipos y su tecnología; la detección de silencio,
 * el filtrado de transcripciones, los tiempos y los errores viven en el núcleo.
 */

export interface CallOptions {
  /** Se aborta cuando el usuario cancela (Esc). El adaptador debe detener su trabajo. */
  readonly signal?: AbortSignal;
}

export interface TranscribeOptions extends CallOptions {
  /** Código ISO-639-1 (p. ej. "es"). Sin valor: autodetección si el proveedor la soporta. */
  readonly language?: string;
}

/**
 * Ciclo de vida opcional de un proveedor con recursos costosos (un modelo cargado, un proceso residente).
 * La sesión de voz los prepara al empezar y los libera al perder la voz o, tras un margen configurable, al terminar.
 */
export interface VoiceResource {
  /** Empieza a preparar el recurso. Idempotente; si falla, el siguiente uso lo reintenta e informa del error. */
  warmUp?(): Promise<void>;
  /** Libera el recurso. Idempotente; el siguiente uso lo vuelve a preparar. */
  release?(): Promise<void>;
}

export interface SpeechToText extends VoiceResource {
  readonly id: string;
  /** Recibe WAV PCM16 mono 16 kHz y devuelve el texto crudo, sin filtrar. */
  transcribe(clip: AudioClip, options?: TranscribeOptions): Promise<string>;
}

export interface TextToSpeech extends VoiceResource {
  readonly id: string;
  synthesize(text: string, options?: CallOptions): Promise<AudioClip>;
}

/** Micrófono: emite PCM16 mono 16 kHz en trozos de cualquier tamaño hasta que se aborte o se deje de iterar. */
export interface AudioSource {
  frames(options?: CallOptions): AsyncIterable<Int16Array>;
}

export interface AudioPlayer {
  /** Resuelve cuando la reproducción termina: el micrófono no se reabre antes. */
  play(clip: AudioClip, options?: CallOptions): Promise<void>;
}

/** Señal sonora breve que indica que el micrófono ya está escuchando. */
export interface Cue {
  play(options?: CallOptions): Promise<void>;
  /**
   * Duración del sonido en ms, si se conoce. La señal suena con el micrófono abierto: con su duración se localiza
   * y se descarta de la grabación sin esperar a que `play` resuelva.
   */
  durationMs?(): Promise<number | undefined>;
}

/** Quién tiene la voz: un proceso del servidor por chat de Claude Code. */
export interface LockOwner {
  readonly id: string;
  /** Nombre legible del chat (normalmente, el proyecto). */
  readonly label: string;
  /** Momento de la reserva, en milisegundos epoch. */
  readonly since: number;
}

export type AcquireResult =
  | { readonly status: 'acquired'; /** Dueño anterior, si se le quitó la voz. */ readonly previous?: LockOwner }
  | { readonly status: 'busy'; readonly owner: LockOwner };

/**
 * Reserva exclusiva de la voz entre chats. Solo un dueño vivo a la vez;
 * un dueño cuyo proceso ya no existe cuenta como libre.
 */
export interface SessionLock {
  /** Idempotente para el dueño actual. Con `takeover`, se la quita a otro dueño vivo. */
  acquire(options?: { readonly takeover?: boolean }): Promise<AcquireResult>;
  /** Solo libera si la reserva es propia. */
  release(): Promise<void>;
  owner(): Promise<LockOwner | null>;
  isMine(): Promise<boolean>;
}

/**
 * Aviso del host: el usuario envió un mensaje escrito mientras se le escuchaba.
 * El host entrega ese mensaje por su cuenta; el aviso solo corta la escucha para que llegue al momento.
 */
export interface TypedInput {
  /** Resuelve con el siguiente mensaje enviado desde que se llama. Si se aborta `signal`, no resuelve. */
  next(signal: AbortSignal): Promise<void>;
}
