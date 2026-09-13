import { describe, expect, it } from 'vitest';
import type { AudioClip } from '../../src/core/audio.js';
import { VoiceError } from '../../src/core/errors.js';
import type { AudioPlayer, TextToSpeech } from '../../src/core/ports.js';
import { createSpeak } from '../../src/core/speak.js';

const clip: AudioClip = { data: new Uint8Array([1, 2, 3]), mimeType: 'audio/mpeg' };

function setup(overrides: { tts?: Partial<TextToSpeech>; player?: Partial<AudioPlayer> } = {}) {
  const log: string[] = [];
  const tts: TextToSpeech = {
    id: 'fake-tts',
    async synthesize(text) {
      log.push(`tts:${text}`);
      return clip;
    },
    ...overrides.tts,
  };
  const player: AudioPlayer = {
    async play(received) {
      log.push(`play:${received === clip}`);
    },
    ...overrides.player,
  };
  const speak = createSpeak({
    tts,
    player,
    wait: async (ms) => {
      log.push(`wait:${ms}`);
    },
  });
  return { speak, log };
}

describe('createSpeak', () => {
  it('sintetiza, reproduce hasta el final y espera settleMs', async () => {
    const { speak, log } = setup();
    await speak({ text: '  Hola  ' });
    expect(log).toEqual(['tts:Hola', 'play:true', 'wait:100']);
  });

  it('rechaza texto vacío con INVALID_INPUT', async () => {
    const { speak, log } = setup();
    await expect(speak({ text: '   ' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(log).toEqual([]);
  });

  it('envuelve fallos del TTS como PROVIDER_FAILED', async () => {
    const { speak } = setup({
      tts: {
        async synthesize() {
          throw new Error('cuota agotada');
        },
      },
    });
    await expect(speak({ text: 'hola' })).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: 'fake-tts: cuota agotada',
    });
  });

  it('envuelve fallos del reproductor como PLAYBACK_FAILED', async () => {
    const { speak } = setup({
      player: {
        async play() {
          throw new Error('sin salida de audio');
        },
      },
    });
    await expect(speak({ text: 'hola' })).rejects.toMatchObject({ code: 'PLAYBACK_FAILED' });
  });

  it('propaga VoiceError del TTS tal cual', async () => {
    const error = new VoiceError('CONFIG_INVALID', 'Falta ELEVENLABS_API_KEY');
    const { speak } = setup({
      tts: {
        async synthesize() {
          throw error;
        },
      },
    });
    await expect(speak({ text: 'hola' })).rejects.toBe(error);
  });

  it('convierte en ABORTED un fallo ocurrido tras cancelar', async () => {
    const controller = new AbortController();
    const { speak } = setup({
      player: {
        async play() {
          controller.abort();
          throw new Error('afplay killed');
        },
      },
    });
    await expect(speak({ text: 'hola', signal: controller.signal })).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('lanza ABORTED sin sintetizar si ya se canceló', async () => {
    const controller = new AbortController();
    controller.abort();
    const { speak, log } = setup();
    await expect(speak({ text: 'hola', signal: controller.signal })).rejects.toMatchObject({ code: 'ABORTED' });
    expect(log).toEqual([]);
  });
});
