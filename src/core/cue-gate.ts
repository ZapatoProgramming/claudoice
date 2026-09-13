import { concatPcm, frameLevelDb } from './endpointer.js';
import type { Cue } from './ports.js';

/**
 * Señal sonora con el micrófono ya abierto.
 *
 * Si la señal sonara antes de abrir el micrófono, se perdería lo que el usuario dice nada más oírla: afplay tarda
 * ~0,5 s más que el propio sonido en terminar y ffmpeg otros ~0,25 s en entregar audio. Por eso el micrófono se abre
 * primero, se calibra con el ruido de la sala, suena la señal y el audio se retiene mientras suena. Al terminar se
 * localiza el sonido de la señal en ese audio y solo se descarta él.
 */

/** Resolución con la que se busca la señal. */
const FRAME_MS = 10;
/** dB sobre el ruido de fondo a partir de los cuales empieza un sonido. */
export const CUE_ONSET_MARGIN_DB = 10;
/** Resonancia de la sala tras el final del sonido. */
export const CUE_REVERB_MS = 100;
/** Tramo final en el que se comprueba que el sonido se apagó: si sigue fuerte, era voz y no la señal. */
export const CUE_CHECK_MS = 100;
/** dB sobre el ruido de fondo por debajo de los cuales ese tramo cuenta como apagado. */
export const CUE_QUIET_MARGIN_DB = 6;
/** Duración supuesta si la señal no informa de la suya. */
export const DEFAULT_CUE_DURATION_MS = 600;
/** Audio máximo retenido esperando a la señal: si el reproductor se cuelga, el micrófono no se queda sordo. */
export const MAX_CUE_WAIT_MS = 3_000;

export type CueLocation =
  | { readonly kind: 'found'; /** Primera muestra posterior al sonido. */ readonly end: number }
  | { readonly kind: 'absent' }
  | { readonly kind: 'pending' };

export interface CueLocateOptions {
  readonly sampleRate: number;
  readonly noiseFloorDb: number | undefined;
  readonly cueDurationMs: number;
}

/**
 * Busca el sonido de la señal en el audio grabado desde que empezó a reproducirse.
 * `absent` si no se oye (auriculares) o si lo primero que suena no se apaga a tiempo (es voz);
 * `pending` si todavía no hay audio suficiente para comprobarlo.
 */
export function locateCue(pcm: Int16Array, { sampleRate, noiseFloorDb, cueDurationMs }: CueLocateOptions): CueLocation {
  if (noiseFloorDb === undefined) return { kind: 'absent' };
  const levels = frameLevels(pcm, sampleRate);
  const onset = levels.findIndex((level) => level >= noiseFloorDb + CUE_ONSET_MARGIN_DB);
  if (onset === -1) return { kind: 'absent' };

  const endFrame = onset + Math.ceil((cueDurationMs + CUE_REVERB_MS) / FRAME_MS);
  if (endFrame > levels.length) return { kind: 'pending' };

  const tail = levels.slice(endFrame - Math.ceil(CUE_CHECK_MS / FRAME_MS), endFrame);
  if ((median(tail) ?? -Infinity) >= noiseFloorDb + CUE_QUIET_MARGIN_DB) return { kind: 'absent' };
  return { kind: 'found', end: endFrame * samplesFor(FRAME_MS, sampleRate) };
}

/** Mediana del nivel: el ruido de fondo, sin que un golpe o una palabra suelta lo desplacen. `undefined` si solo hay silencio digital. */
export function noiseFloorDb(pcm: Int16Array, sampleRate: number): number | undefined {
  return median(frameLevels(pcm, sampleRate).filter(Number.isFinite));
}

export interface CueGateOptions {
  readonly cue: Cue;
  readonly sampleRate: number;
  /** Audio que pasa antes de que suene la señal: el endpointer calibra con él y la puerta mide el ruido de fondo. */
  readonly leadMs: number;
  /** Detiene la señal si sigue sonando cuando termina la escucha. */
  readonly signal?: AbortSignal;
  readonly maxWaitMs?: number;
}

export interface CueGate {
  /** Recibe audio del micrófono y devuelve el que debe analizarse: nada mientras suena la señal y, después, sin ella. */
  push(chunk: Int16Array): readonly Int16Array[];
}

export function createCueGate(options: CueGateOptions): CueGate {
  const { cue, sampleRate } = options;
  const leadSamples = samplesFor(options.leadMs, sampleRate);
  const maxWaitSamples = samplesFor(options.maxWaitMs ?? MAX_CUE_WAIT_MS, sampleRate);

  let state: 'lead' | 'playing' | 'open' = 'lead';
  let lead: Int16Array[] = [];
  let leadLength = 0;
  let held: Int16Array[] = [];
  let heldLength = 0;
  let floorDb: number | undefined;
  let finished = false;
  let cueDurationMs = DEFAULT_CUE_DURATION_MS;

  // Se pide ya para tenerla cuando la señal termine; el adaptador la guarda en caché.
  cue.durationMs?.().then(
    (ms) => {
      if (ms !== undefined && ms > 0) cueDurationMs = ms;
    },
    () => {},
  );

  const play = () => {
    state = 'playing';
    floorDb = noiseFloorDb(concatPcm(lead), sampleRate);
    lead = [];
    const done = () => {
      finished = true;
    };
    // Decorativa: si falla, se sigue escuchando como si hubiera terminado.
    cue.play({ signal: options.signal }).then(done, done);
  };

  const release = (): readonly Int16Array[] => {
    const audio = concatPcm(held);
    const location = locateCue(audio, { sampleRate, noiseFloorDb: floorDb, cueDurationMs });
    if (location.kind === 'pending' && heldLength < maxWaitSamples) return [];
    state = 'open';
    held = [];
    return location.kind === 'found' ? [audio.subarray(location.end)] : [audio];
  };

  return {
    push(chunk) {
      if (state === 'open') return [chunk];
      if (state === 'lead') {
        lead.push(chunk);
        leadLength += chunk.length;
        if (leadLength >= leadSamples) play();
        return [chunk];
      }
      held.push(chunk);
      heldLength += chunk.length;
      return finished || heldLength >= maxWaitSamples ? release() : [];
    },
  };
}

function frameLevels(pcm: Int16Array, sampleRate: number): number[] {
  const frameSamples = samplesFor(FRAME_MS, sampleRate);
  const levels: number[] = [];
  for (let offset = 0; offset + frameSamples <= pcm.length; offset += frameSamples) {
    levels.push(frameLevelDb(pcm.subarray(offset, offset + frameSamples)));
  }
  return levels;
}

function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  // Comparador explícito: `a - b` da NaN con -Infinity (silencio digital).
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return sorted[Math.floor(sorted.length / 2)];
}

const samplesFor = (ms: number, sampleRate: number) => Math.round((sampleRate * ms) / 1000);
