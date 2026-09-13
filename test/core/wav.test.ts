import { describe, expect, it } from 'vitest';
import { encodeWav } from '../../src/core/wav.js';

const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length));

describe('encodeWav', () => {
  it('genera una cabecera RIFF/WAVE PCM16 mono 16 kHz correcta', () => {
    const pcm = Int16Array.from([0, 1, -1, 32767, -32768]);
    const clip = encodeWav(pcm);
    const view = new DataView(clip.data.buffer, clip.data.byteOffset, clip.data.byteLength);

    expect(clip.mimeType).toBe('audio/wav');
    expect(clip.data.byteLength).toBe(44 + pcm.length * 2);
    expect(ascii(clip.data, 0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + pcm.length * 2);
    expect(ascii(clip.data, 8, 4)).toBe('WAVE');
    expect(ascii(clip.data, 12, 4)).toBe('fmt ');
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(32_000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(ascii(clip.data, 36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(pcm.length * 2);
  });

  it('escribe las muestras en little-endian', () => {
    const clip = encodeWav(Int16Array.from([32767, -32768]));
    const view = new DataView(clip.data.buffer);
    expect(view.getInt16(44, true)).toBe(32767);
    expect(view.getInt16(46, true)).toBe(-32768);
  });
});
