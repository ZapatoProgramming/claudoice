import { PCM_SAMPLE_RATE } from './audio.js';

/**
 * Detección de fin de frase (VAD por energía), sin I/O.
 * Recibe trozos PCM16 de cualquier tamaño, los corta en frames y decide
 * cuándo empezó y terminó de hablar el usuario.
 */

export interface EndpointerOptions {
  readonly sampleRate: number;
  readonly frameMs: number;
  /** Tiempo inicial para medir el ruido de fondo. */
  readonly calibrationMs: number;
  /** dB por encima del ruido de fondo que cuentan como voz. */
  readonly noiseMarginDb: number;
  /** Límites del umbral: evita que una sala muy silenciosa o muy ruidosa lo desajuste. */
  readonly minThresholdDb: number;
  readonly maxThresholdDb: number;
  /** Voz continua necesaria para considerar que empezó a hablar. */
  readonly speechStartMs: number;
  /** Silencio que da por terminada la frase. */
  readonly silenceMs: number;
  /** Voz total mínima; por debajo se descarta como ruido (golpes, clics). */
  readonly minSpeechMs: number;
  /** Audio previo al inicio que se conserva para no cortar la primera sílaba. */
  readonly preRollMs: number;
  /** Silencio final que se conserva tras la última palabra. */
  readonly tailMs: number;
  /** Duración máxima de la escucha completa. */
  readonly maxMs: number;
  /** Ceros absolutos desde el inicio que indican un micrófono sin permiso o desconectado. */
  readonly deadInputMs: number;
}

export const DEFAULT_ENDPOINTER_OPTIONS: EndpointerOptions = {
  sampleRate: PCM_SAMPLE_RATE,
  frameMs: 30,
  calibrationMs: 150,
  noiseMarginDb: 12,
  minThresholdDb: -45,
  maxThresholdDb: -30,
  speechStartMs: 150,
  silenceMs: 2_000,
  minSpeechMs: 400,
  preRollMs: 300,
  tailMs: 300,
  maxMs: 90_000,
  deadInputMs: 1_500,
};

/** Percentil de los niveles de calibración que se toma como ruido de fondo. */
const NOISE_PERCENTILE = 0.2;
/** Fracción con la que el ruido de fondo estimado baja hacia un frame más silencioso. */
const NOISE_FALL_RATE = 0.2;

export type EndpointResult =
  | { readonly kind: 'speech'; readonly pcm: Int16Array; readonly truncated: boolean }
  | { readonly kind: 'no_speech' }
  | { readonly kind: 'dead_input' };

export interface Endpointer {
  /** Devuelve `null` mientras siga escuchando; el primer resultado es definitivo. */
  push(chunk: Int16Array): EndpointResult | null;
}

type State = 'calibrating' | 'waiting' | 'speaking';

export function createEndpointer(overrides: Partial<EndpointerOptions> = {}): Endpointer {
  const o: EndpointerOptions = { ...DEFAULT_ENDPOINTER_OPTIONS, ...overrides };
  const frameSamples = Math.round((o.sampleRate * o.frameMs) / 1000);
  const toFrames = (ms: number) => Math.max(1, Math.ceil(ms / o.frameMs));

  const calibrationFrames = o.calibrationMs > 0 ? toFrames(o.calibrationMs) : 0;
  const startFrames = toFrames(o.speechStartMs);
  const silenceFrames = toFrames(o.silenceMs);
  const minSpeechFrames = toFrames(o.minSpeechMs);
  const tailFrames = toFrames(o.tailMs);
  const historyLimit = toFrames(o.preRollMs) + startFrames;

  let state: State = calibrationFrames > 0 ? 'calibrating' : 'waiting';
  let noiseFloorDb: number | undefined;
  let threshold = o.minThresholdDb;
  let pending = new Int16Array(0);
  let elapsedFrames = 0;
  let zeroFrames = 0;
  let sawSignal = false;
  let result: EndpointResult | null = null;

  const calibrationLevels: number[] = [];
  let history: Int16Array[] = [];
  let recorded: Int16Array[] = [];
  let loudRun = 0;
  let voicedFrames = 0;
  let silentRun = 0;

  const remember = (frame: Int16Array) => {
    history.push(frame);
    if (history.length > historyLimit) history.shift();
  };

  /**
   * El ruido estimado solo baja. Si el usuario ya hablaba durante la calibración, su voz quedó medida
   * como ruido y el umbral subió demasiado; la primera pausa lo corrige.
   */
  const trackNoise = (level: number) => {
    if (noiseFloorDb === undefined || !Number.isFinite(level) || level >= noiseFloorDb) return;
    noiseFloorDb += (level - noiseFloorDb) * NOISE_FALL_RATE;
    threshold = thresholdFor(noiseFloorDb, o);
  };

  const finishSpeech = (truncated: boolean): EndpointResult => {
    const trailingSilenceToDrop = Math.max(0, silentRun - tailFrames);
    const kept = recorded.slice(0, recorded.length - trailingSilenceToDrop);
    return { kind: 'speech', pcm: concatPcm(kept), truncated };
  };

  const step = (frame: Int16Array): EndpointResult | null => {
    elapsedFrames++;
    const level = frameLevelDb(frame);
    if (level === -Infinity) zeroFrames++;
    else sawSignal = true;
    if (!sawSignal && zeroFrames * o.frameMs >= o.deadInputMs) return { kind: 'dead_input' };

    switch (state) {
      case 'calibrating':
        calibrationLevels.push(level);
        remember(frame);
        if (calibrationLevels.length >= calibrationFrames) {
          noiseFloorDb = calibratedNoiseFloor(calibrationLevels);
          threshold = noiseFloorDb === undefined ? o.minThresholdDb : thresholdFor(noiseFloorDb, o);
          state = 'waiting';
        }
        break;

      case 'waiting':
        trackNoise(level);
        remember(frame);
        loudRun = level >= threshold ? loudRun + 1 : 0;
        if (loudRun >= startFrames) {
          state = 'speaking';
          recorded = history;
          history = [];
          voicedFrames = loudRun;
          silentRun = 0;
        }
        break;

      case 'speaking':
        trackNoise(level);
        recorded.push(frame);
        if (level >= threshold) {
          voicedFrames++;
          silentRun = 0;
        } else {
          silentRun++;
        }
        if (silentRun >= silenceFrames) {
          if (voicedFrames >= minSpeechFrames) return finishSpeech(false);
          // Ruido breve: se descarta y se sigue esperando.
          state = 'waiting';
          recorded = [];
          voicedFrames = 0;
          silentRun = 0;
          loudRun = 0;
        }
        break;
    }

    if (elapsedFrames * o.frameMs >= o.maxMs) {
      if (state === 'speaking' && voicedFrames >= minSpeechFrames) return finishSpeech(true);
      return { kind: 'no_speech' };
    }
    return null;
  };

  return {
    push(chunk) {
      if (result) return result;
      const data = pending.length > 0 ? concatPcm([pending, chunk]) : chunk;
      let offset = 0;
      while (data.length - offset >= frameSamples) {
        result = step(data.subarray(offset, offset + frameSamples).slice());
        offset += frameSamples;
        if (result) return result;
      }
      pending = data.slice(offset);
      return null;
    },
  };
}

/** Nivel RMS del frame en dBFS; `-Infinity` para silencio digital absoluto. */
export function frameLevelDb(frame: Int16Array): number {
  if (frame.length === 0) return -Infinity;
  let sum = 0;
  for (let i = 0; i < frame.length; i++) {
    const sample = frame[i]! / 32768;
    sum += sample * sample;
  }
  const rms = Math.sqrt(sum / frame.length);
  return rms === 0 ? -Infinity : 20 * Math.log10(rms);
}

export function concatPcm(parts: readonly Int16Array[]): Int16Array {
  const total = parts.reduce((n, part) => n + part.length, 0);
  const out = new Int16Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Percentil bajo en lugar de media: los frames con voz durante la calibración no arrastran la estimación. */
function calibratedNoiseFloor(levels: readonly number[]): number | undefined {
  const finite = levels.filter(Number.isFinite).sort((a, b) => a - b);
  return finite[Math.floor((finite.length - 1) * NOISE_PERCENTILE)];
}

function thresholdFor(noiseFloorDb: number, o: EndpointerOptions): number {
  return clamp(noiseFloorDb + o.noiseMarginDb, o.minThresholdDb, o.maxThresholdDb);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
