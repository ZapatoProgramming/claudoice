import { describe, expect, it, vi } from 'vitest';
import type { AudioClip } from '../../src/core/audio.js';
import { VoiceError } from '../../src/core/errors.js';
import type { AudioPlayer, TextToSpeech } from '../../src/core/ports.js';
import { createSpeechQueue, type PlaybackGuard } from '../../src/core/speech-queue.js';

/** Deja correr las promesas pendientes. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const decode = (clip: AudioClip) => new TextDecoder().decode(clip.data);

/** TTS que devuelve el propio texto como audio y registra lo que se le pide. */
function fakeTts(fails: (text: string) => boolean = () => false, hangs: (text: string) => boolean = () => false) {
  const synthesized: string[] = [];
  const tts: TextToSpeech = {
    id: 'falso',
    async synthesize(text) {
      synthesized.push(text);
      // Como un servidor que no atiende la cancelación: no termina nunca.
      if (hangs(text)) await new Promise<never>(() => {});
      if (fails(text)) throw new Error('sin voz');
      return { data: new TextEncoder().encode(text), mimeType: 'audio/wav' };
    },
  };
  return { tts, synthesized };
}

/** Reproductor que no termina una frase hasta que el test la suelta con `finish`. */
function fakePlayer(fails: (text: string) => boolean = () => false) {
  const played: string[] = [];
  const signals: AbortSignal[] = [];
  const sounding: Array<() => void> = [];
  const player: AudioPlayer = {
    play(clip, { signal } = {}) {
      const text = decode(clip);
      played.push(text);
      if (signal) signals.push(signal);
      if (fails(text)) return Promise.reject(new Error('altavoz roto'));
      return new Promise<void>((resolve, reject) => {
        sounding.push(resolve);
        signal?.addEventListener('abort', () => reject(new VoiceError('ABORTED', 'cancelado')), { once: true });
      });
    },
  };
  /** Termina la frase que suena y deja avanzar la cola. */
  const finish = async () => {
    sounding.shift()?.();
    await flush();
  };
  /** Termina todo lo que vaya sonando. */
  const finishAll = async () => {
    for (let i = 0; i < 20; i++) await finish();
  };
  return { player, played, signals, finish, finishAll };
}

function setup(
  options: {
    ttsFails?: (text: string) => boolean;
    ttsHangs?: (text: string) => boolean;
    playerFails?: (text: string) => boolean;
    guard?: PlaybackGuard;
    onIdle?: () => void;
  } = {},
) {
  let clock = 0;
  const { tts, synthesized } = fakeTts(options.ttsFails, options.ttsHangs);
  const { player, played, signals, finish, finishAll } = fakePlayer(options.playerFails);
  const waits: number[] = [];
  const onIdle = vi.fn(options.onIdle);
  const queue = createSpeechQueue({
    tts,
    player,
    guard: options.guard,
    onIdle,
    now: () => clock,
    wait: async (ms) => {
      waits.push(ms);
    },
  });
  return {
    queue,
    synthesized,
    played,
    signals,
    finish,
    finishAll,
    waits,
    onIdle,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('createSpeechQueue', () => {
  describe('respuestas', () => {
    it('devuelve antes de sonar y reproduce las líneas en orden', async () => {
      const { queue, played, finish } = setup();
      queue.say('Sí, en local.\nEn local está Parakeet.');
      expect(played).toEqual([]);
      await flush();
      expect(played).toEqual(['Sí, en local.']);
      await finish();
      expect(played).toEqual(['Sí, en local.', 'En local está Parakeet.']);
    });

    it('dice de una vez las frases de una misma línea', async () => {
      const { queue, played } = setup();
      queue.say('Así es. Antes esperaba a que sonara todo. Ahora no.');
      await flush();
      expect(played).toEqual(['Así es. Antes esperaba a que sonara todo. Ahora no.']);
    });

    it('genera solo una línea por delante de la que suena', async () => {
      const { queue, synthesized, played } = setup();
      queue.say('Primera frase larga.\nSegunda frase larga.\nTercera frase larga.');
      await flush();
      expect(played).toEqual(['Primera frase larga.']);
      expect(synthesized).toEqual(['Primera frase larga.', 'Segunda frase larga.']);
    });

    it('reproduce dos respuestas seguidas, en orden y sin descartar ninguna', async () => {
      const { queue, played, finishAll } = setup();
      queue.say('Deme un momento.');
      queue.say('Aquí está la respuesta completa.');
      await flush();
      await finishAll();
      expect(played).toEqual(['Deme un momento.', 'Aquí está la respuesta completa.']);
    });
  });

  describe('pasos', () => {
    it('reproduce un paso con la cola vacía', async () => {
      const { queue, played } = setup();
      queue.step('Mido cuánto tarda Whisper');
      await flush();
      expect(played).toEqual(['Mido cuánto tarda Whisper']);
    });

    it('descarta un paso cuando llega otro más nuevo', async () => {
      const { queue, played, finishAll } = setup();
      queue.say('Una respuesta que suena.');
      await flush();
      queue.step('Paso uno');
      queue.step('Paso dos');
      await finishAll();
      expect(played).toEqual(['Una respuesta que suena.', 'Paso dos']);
    });

    it('descarta un paso cuando llega una respuesta', async () => {
      const { queue, played, finishAll } = setup();
      queue.say('Una respuesta que suena.');
      await flush();
      queue.step('Paso viejo');
      queue.say('Otra respuesta larga.');
      await finishAll();
      expect(played).toEqual(['Una respuesta que suena.', 'Otra respuesta larga.']);
    });

    it('descarta un paso que lleva más de 8 s esperando', async () => {
      const { queue, played, finishAll, advance } = setup();
      queue.say('Una respuesta larga que suena.');
      await flush();
      queue.step('Paso viejo');
      advance(8_001);
      await finishAll();
      expect(played).toEqual(['Una respuesta larga que suena.']);
    });

    it('una respuesta no espera a que termine de generarse un paso que ya sobra', async () => {
      const { queue, played } = setup({ ttsHangs: (text) => text === 'Paso lento' });
      queue.step('Paso lento');
      await flush();
      queue.say('Respuesta.');
      await flush();
      await flush();
      expect(played).toEqual(['Respuesta.']);
    });

    it('no reproduce un paso ya generado que dejó de ser lo último', async () => {
      const { queue, played, synthesized, finishAll } = setup();
      queue.say('Una respuesta que suena.');
      await flush();
      queue.step('Paso uno');
      await flush();
      expect(synthesized).toContain('Paso uno');
      queue.say('Respuesta nueva.');
      await finishAll();
      expect(played).toEqual(['Una respuesta que suena.', 'Respuesta nueva.']);
    });
  });

  describe('interrupt y stop', () => {
    it('interrupt deja terminar la frase que suena y descarta el resto', async () => {
      const { queue, played, signals, finishAll } = setup();
      queue.say('Primera frase larga.\nSegunda frase larga.\nTercera frase larga.');
      await flush();
      queue.interrupt();
      expect(signals[0]?.aborted).toBe(false);
      await finishAll();
      expect(played).toEqual(['Primera frase larga.']);
    });

    it('interrupt con la cola vacía no impide la siguiente respuesta', async () => {
      const { queue, played } = setup();
      queue.interrupt();
      queue.say('Hola de nuevo.');
      await flush();
      expect(played).toEqual(['Hola de nuevo.']);
    });

    it('stop corta la frase que suena y no reproduce nada más', async () => {
      const { queue, played, signals, finishAll } = setup();
      queue.say('Primera frase larga.\nSegunda frase larga.');
      await flush();
      queue.stop();
      expect(signals[0]?.aborted).toBe(true);
      await finishAll();
      expect(played).toEqual(['Primera frase larga.']);
    });
  });

  describe('idle', () => {
    it('resuelve tras la última frase y la pausa de 100 ms', async () => {
      const { queue, finish, waits } = setup();
      queue.say('Una frase.');
      let done = false;
      void queue.idle().then(() => {
        done = true;
      });
      await flush();
      expect(done).toBe(false);
      await finish();
      expect(waits).toEqual([100]);
      expect(done).toBe(true);
    });

    it('resuelve al momento con la cola vacía', async () => {
      const { queue } = setup();
      await expect(queue.idle()).resolves.toBeUndefined();
    });

    it('resuelve sin esperar si se aborta su signal', async () => {
      const { queue } = setup();
      queue.say('Una frase que no termina.');
      await flush();
      const controller = new AbortController();
      const idle = queue.idle(controller.signal);
      controller.abort();
      await expect(idle).resolves.toBeUndefined();
    });
  });

  describe('reserva de la voz', () => {
    it('si otro chat toma la voz, descarta lo pendiente y avisa con paused', async () => {
      const guard: PlaybackGuard = async () => 'paused';
      const { queue, played, onIdle } = setup({ guard });
      queue.say('Primera frase larga.\nSegunda frase larga.');
      await flush();
      await flush();
      expect(played).toEqual([]);
      expect(onIdle).toHaveBeenCalledExactlyOnceWith('paused');
    });

    it('un fallo al avisar de que se vació no detiene la cola', async () => {
      const { queue, played, finishAll } = setup({
        onIdle: () => {
          throw new Error('el micrófono no arma');
        },
      });
      queue.say('Hola.');
      await flush();
      await finishAll();
      queue.say('Otra respuesta.');
      await flush();
      expect(played).toEqual(['Hola.', 'Otra respuesta.']);
    });

    it('avisa una sola vez con ok al vaciarse', async () => {
      const { queue, onIdle, finishAll } = setup();
      queue.say('Primera frase larga.\nSegunda frase larga.');
      await flush();
      await finishAll();
      expect(onIdle).toHaveBeenCalledExactlyOnceWith('ok');
    });
  });

  describe('errores', () => {
    it('si falla el TTS en una frase, sigue con las demás y guarda el error una vez', async () => {
      const { queue, played, finishAll } = setup({ ttsFails: (text) => text.startsWith('Segunda') });
      queue.say('Primera frase larga.\nSegunda frase larga.\nTercera frase larga.');
      await flush();
      await finishAll();
      expect(played).toEqual(['Primera frase larga.', 'Tercera frase larga.']);
      expect(queue.takeError()).toMatchObject({ code: 'PROVIDER_FAILED' });
      expect(queue.takeError()).toBeUndefined();
    });

    it('un fallo del reproductor se guarda como PLAYBACK_FAILED', async () => {
      const { queue } = setup({ playerFails: () => true });
      queue.say('Una frase.');
      await queue.idle();
      expect(queue.takeError()).toMatchObject({ code: 'PLAYBACK_FAILED' });
    });

    it('lo que falla tras stop no se guarda', async () => {
      const { queue, finishAll } = setup();
      queue.say('Una frase que se corta.');
      await flush();
      queue.stop();
      await finishAll();
      expect(queue.takeError()).toBeUndefined();
    });
  });
});
