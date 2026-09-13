import { PCM_CHANNELS, PCM_SAMPLE_RATE, type AudioClip } from './audio.js';

const HEADER_BYTES = 44;

/** Empaqueta PCM16 little-endian en un WAV estándar. */
export function encodeWav(
  pcm: Int16Array,
  sampleRate: number = PCM_SAMPLE_RATE,
  channels: number = PCM_CHANNELS,
): AudioClip {
  const dataBytes = pcm.length * 2;
  const buffer = new ArrayBuffer(HEADER_BYTES + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // tamaño del bloque fmt
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true); // byte rate
  view.setUint16(32, channels * 2, true); // block align
  view.setUint16(34, 16, true); // bits por muestra
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(HEADER_BYTES + i * 2, pcm[i]!, true);
  }

  return { data: new Uint8Array(buffer), mimeType: 'audio/wav', sampleRate, channels };
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}
