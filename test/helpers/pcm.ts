import { PCM_SAMPLE_RATE } from '../../src/core/audio.js';
import { concatPcm, type Endpointer, type EndpointResult } from '../../src/core/endpointer.js';

const samplesFor = (ms: number) => Math.round((PCM_SAMPLE_RATE * ms) / 1000);

/** Seno a ~-15 dBFS por defecto: se detecta como voz. */
export function tone(ms: number, amplitude = 8_000, frequency = 220): Int16Array {
  const out = new Int16Array(samplesFor(ms));
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.round(amplitude * Math.sin((2 * Math.PI * frequency * i) / PCM_SAMPLE_RATE));
  }
  return out;
}

/** Ruido de fondo determinista a ~-65 dBFS: no es voz, pero tampoco silencio digital. */
export function roomNoise(ms: number, amplitude = 30): Int16Array {
  const out = new Int16Array(samplesFor(ms));
  let seed = 12345;
  for (let i = 0; i < out.length; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    out[i] = Math.round(((seed / 0x7fffffff) * 2 - 1) * amplitude);
  }
  return out;
}

export function zeros(ms: number): Int16Array {
  return new Int16Array(samplesFor(ms));
}

export const concat = (...parts: Int16Array[]) => concatPcm(parts);

export function chunks(pcm: Int16Array, size = 1_000): Int16Array[] {
  const out: Int16Array[] = [];
  for (let offset = 0; offset < pcm.length; offset += size) out.push(pcm.slice(offset, offset + size));
  return out;
}

/** Alimenta el endpointer por trozos y devuelve el primer resultado (o null si sigue escuchando). */
export function feed(endpointer: Endpointer, pcm: Int16Array, size = 1_000): EndpointResult | null {
  for (const chunk of chunks(pcm, size)) {
    const result = endpointer.push(chunk);
    if (result) return result;
  }
  return null;
}

export const msOf = (pcm: Int16Array) => (pcm.length / PCM_SAMPLE_RATE) * 1000;
