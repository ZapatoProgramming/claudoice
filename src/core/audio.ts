/** Frecuencia y canales del PCM que circula por el núcleo (micrófono → VAD → STT). */
export const PCM_SAMPLE_RATE = 16_000;
export const PCM_CHANNELS = 1;

/** Audio codificado que cruza los puertos. `mimeType` dice cómo interpretar `data`. */
export interface AudioClip {
  readonly data: Uint8Array;
  readonly mimeType: string;
  readonly sampleRate?: number;
  readonly channels?: number;
}
