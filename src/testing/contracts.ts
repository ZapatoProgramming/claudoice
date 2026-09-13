import { describe, expect, it } from 'vitest';
import type { AudioClip } from '../core/audio.js';
import type { SpeechToText, TextToSpeech } from '../core/ports.js';
import { encodeWav } from '../core/wav.js';

/**
 * Suites de contrato reutilizables. Cualquier adaptador (de este repo o de terceros)
 * las ejecuta en su test para garantizar que encaja con el núcleo:
 *
 *   runSttContract({ name: 'mi-stt', create: () => miStt(configDeTest) });
 */

export interface SttContractOptions {
  readonly name: string;
  readonly create: () => SpeechToText | Promise<SpeechToText>;
  /** Clip de entrada; por defecto 1 s de silencio en WAV PCM16 mono 16 kHz. */
  readonly clip?: AudioClip;
}

export function runSttContract({ name, create, clip = encodeWav(new Int16Array(16_000)) }: SttContractOptions): void {
  describe(`contrato SpeechToText: ${name}`, () => {
    it('expone un id no vacío', async () => {
      expect((await create()).id).toMatch(/\S/);
    });

    it('devuelve un string al transcribir un WAV PCM16 mono 16 kHz', async () => {
      const text = await (await create()).transcribe(clip, { language: 'es' });
      expect(typeof text).toBe('string');
    });

    it('rechaza con VoiceError ABORTED si la operación ya está cancelada', async () => {
      const controller = new AbortController();
      controller.abort();
      await expect((await create()).transcribe(clip, { signal: controller.signal })).rejects.toMatchObject({
        name: 'VoiceError',
        code: 'ABORTED',
      });
    });
  });
}

export interface TtsContractOptions {
  readonly name: string;
  readonly create: () => TextToSpeech | Promise<TextToSpeech>;
  readonly text?: string;
}

export function runTtsContract({ name, create, text = 'Hola, esto es una prueba.' }: TtsContractOptions): void {
  describe(`contrato TextToSpeech: ${name}`, () => {
    it('expone un id no vacío', async () => {
      expect((await create()).id).toMatch(/\S/);
    });

    it('devuelve un AudioClip con datos y un mimeType de audio', async () => {
      const clip = await (await create()).synthesize(text);
      expect(clip.data.byteLength).toBeGreaterThan(0);
      expect(clip.mimeType).toMatch(/^audio\//);
    });

    it('rechaza con VoiceError ABORTED si la operación ya está cancelada', async () => {
      const controller = new AbortController();
      controller.abort();
      await expect((await create()).synthesize(text, { signal: controller.signal })).rejects.toMatchObject({
        name: 'VoiceError',
        code: 'ABORTED',
      });
    });
  });
}
