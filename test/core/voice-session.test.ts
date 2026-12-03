import { describe, expect, it, vi } from 'vitest';
import type { Ask } from '../../src/core/ask.js';
import { VoiceError } from '../../src/core/errors.js';
import type { Listen, ListenResult } from '../../src/core/listen.js';
import { createMemoryLockHub } from '../../src/core/memory-lock.js';
import { createMicrophoneSelection } from '../../src/core/microphone.js';
import type { AudioPlayer, SessionLock, TextToSpeech, TypedInput, VoiceResource } from '../../src/core/ports.js';
import type { Speak } from '../../src/core/speak.js';
import {
  createSpeechQueue,
  type PlaybackOutcome,
  type SpeechQueue,
  type SpeechQueueHooks,
} from '../../src/core/speech-queue.js';
import { createVoiceSession, type VoiceSession } from '../../src/core/voice-session.js';

const MINUTE = 60_000;

/** Operación que no termina hasta que se aborta su signal. */
const untilAborted = (signal?: AbortSignal) =>
  new Promise<never>((_, reject) => {
    signal?.addEventListener('abort', () => reject(new VoiceError('ABORTED', 'cancelado')), { once: true });
  });

/** Recurso simulado: registra cuándo se prepara y cuándo se libera. */
function fakeResource(warmUp: () => Promise<void> = async () => {}) {
  return { warmUp: vi.fn(warmUp), release: vi.fn(async () => {}) };
}

function setup(
  overrides: {
    listen?: Listen;
    speak?: Speak;
    ask?: Ask;
    resources?: { a?: readonly VoiceResource[]; b?: readonly VoiceResource[] };
    inputResources?: { a?: readonly VoiceResource[]; b?: readonly VoiceResource[] };
    releaseDelayMs?: number;
    idleReleaseMs?: number;
  } = {},
) {
  let clock = 10 * MINUTE;
  const now = () => clock;
  const hub = createMemoryLockHub(now);
  const calls: string[] = [];

  const sessionFor = (lock: SessionLock, resources?: readonly VoiceResource[], inputResources?: readonly VoiceResource[]) =>
    createVoiceSession({
      lock,
      now,
      resources,
      inputResources,
      checkIntervalMs: 5,
      releaseDelayMs: overrides.releaseDelayMs,
      idleReleaseMs: overrides.idleReleaseMs,
      idleCheckIntervalMs: 5,
      listen:
        overrides.listen ??
        (async () => {
          calls.push('listen');
          return { status: 'ok', text: 'hola' };
        }),
      speak:
        overrides.speak ??
        (async () => {
          calls.push('speak');
        }),
      ask:
        overrides.ask ??
        (async () => {
          calls.push('ask');
          return { status: 'no_answer' };
        }),
    });

  return {
    calls,
    a: sessionFor(hub.lockFor('Proyecto A'), overrides.resources?.a, overrides.inputResources?.a),
    b: sessionFor(hub.lockFor('Proyecto B'), overrides.resources?.b, overrides.inputResources?.b),
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('createVoiceSession', () => {
  describe('start', () => {
    it('reserva la voz si está libre', async () => {
      const { a } = setup();
      await expect(a.start()).resolves.toEqual({ status: 'started' });
    });

    it('informa de quién la tiene y desde hace cuántos minutos', async () => {
      const { a, b, advance } = setup();
      await a.start();
      advance(4 * MINUTE + 30_000);

      await expect(b.start()).resolves.toEqual({
        status: 'busy',
        owner: { label: 'Proyecto A', activeForMinutes: 4 },
      });
    });

    it('con takeover, se queda la voz e indica a quién se la quitó', async () => {
      const { a, b, advance } = setup();
      await a.start();
      advance(2 * MINUTE);

      await expect(b.start({ takeover: true })).resolves.toEqual({
        status: 'started',
        tookOverFrom: { label: 'Proyecto A', activeForMinutes: 2 },
      });
    });
  });

  describe('operaciones de voz', () => {
    it('reservan la voz automáticamente si está libre', async () => {
      const { a, b, calls } = setup();

      await expect(a.listen()).resolves.toEqual({ status: 'ok', text: 'hola' });
      await expect(b.start()).resolves.toMatchObject({ status: 'busy' });
      expect(calls).toEqual(['listen']);
    });

    it('devuelven paused sin tocar el micrófono ni el altavoz si otro chat tiene la voz', async () => {
      const { a, b, calls } = setup();
      await a.start();

      await expect(b.listen()).resolves.toEqual({ status: 'paused', by: { label: 'Proyecto A', activeForMinutes: 0 } });
      await expect(b.speak({ text: 'hola' })).resolves.toMatchObject({ status: 'paused' });
      await expect(
        b.ask({ question: '¿Sí?', options: [{ label: 'Sí' }, { label: 'No' }] }),
      ).resolves.toMatchObject({ status: 'paused' });
      expect(calls).toEqual([]);
    });

    it('speak devuelve ok cuando termina de hablar', async () => {
      const { a, calls } = setup();
      await expect(a.speak({ text: 'Listo.' })).resolves.toEqual({ status: 'ok' });
      expect(calls).toEqual(['speak']);
    });

    it('cortan un listen en curso cuando otro chat toma la voz', async () => {
      const signals: AbortSignal[] = [];
      const { a, b } = setup({
        listen: ({ signal } = {}) => {
          signals.push(signal!);
          return untilAborted(signal);
        },
      });
      await a.start();

      const pending = a.listen();
      await new Promise((resolve) => setTimeout(resolve, 15));
      await b.start({ takeover: true });

      await expect(pending).resolves.toEqual({ status: 'paused', by: { label: 'Proyecto B', activeForMinutes: 0 } });
      expect(signals[0]!.aborted).toBe(true);
    });

    it('devuelven paused aunque la operación termine con normalidad tras perder la voz', async () => {
      const { a, b } = setup({
        speak: async ({ signal } = { text: '' }) => {
          await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
        },
      });
      await a.start();

      const pending = a.speak({ text: 'hola' });
      await new Promise((resolve) => setTimeout(resolve, 15));
      await b.start({ takeover: true });

      await expect(pending).resolves.toMatchObject({ status: 'paused' });
    });

    it('propagan la cancelación del usuario como error si no se perdió la voz', async () => {
      const { a } = setup({ listen: ({ signal } = {}) => untilAborted(signal) });
      const controller = new AbortController();

      const pending = a.listen({ signal: controller.signal });
      setTimeout(() => controller.abort(), 10);

      await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
    });

    it('propagan los errores de la operación', async () => {
      const error = new VoiceError('MIC_UNAVAILABLE', 'sin micro');
      const { a } = setup({
        listen: async () => {
          throw error;
        },
      });
      await expect(a.listen()).rejects.toBe(error);
    });

    it('cambia a texto, cierra el micrófono y devuelve input_paused a una escucha activa', async () => {
      const close = vi.fn(async () => {});
      const listen = Object.assign(
        async ({ signal }: { signal?: AbortSignal } = {}) => untilAborted(signal),
        { close },
      );
      const { a } = setup({ listen });
      await a.start();

      const pending = a.listen();
      await new Promise((resolve) => setTimeout(resolve, 15));
      await a.setInputMode('text');

      await expect(pending).resolves.toEqual({ status: 'input_paused' });
      expect(close).toHaveBeenCalledOnce();
    });

    it('descarta un resultado que llega tarde después de empezar a escribir', async () => {
      let resolveListen!: (result: { status: 'ok'; text: string }) => void;
      const close = vi.fn(async () => {});
      const listen = Object.assign(
        async () => new Promise<{ status: 'ok'; text: string }>((resolve) => {
          resolveListen = resolve;
        }),
        { close },
      );
      const { a } = setup({ listen });
      await a.start();

      const pending = a.listen();
      await new Promise((resolve) => setTimeout(resolve, 15));
      await a.setInputMode('text');
      resolveListen({ status: 'ok', text: 'audio anterior' });

      await expect(pending).resolves.toEqual({ status: 'input_paused' });
      expect(close).toHaveBeenCalledOnce();
    });
  });

  describe('mensajes escritos', () => {
    /** Aviso del host que se dispara a mano; registra si se canceló la vigilancia. */
    function manualTypedInput() {
      let fire!: () => void;
      let watching: AbortSignal | undefined;
      const typedInput: TypedInput = {
        next: (signal) => {
          watching = signal;
          return new Promise<void>((resolve) => {
            fire = resolve;
          });
        },
      };
      return { typedInput, fire: () => fire(), watching: () => watching };
    }

    it('corta una escucha en curso y devuelve typed cuando el usuario envía texto', async () => {
      const listen = vi.fn(async ({ signal }: { signal?: AbortSignal } = {}) => untilAborted(signal));
      const { a } = setup({ listen });
      await a.start();
      const typed = manualTypedInput();

      const pending = a.listen({ typedInput: typed.typedInput });
      await new Promise((resolve) => setTimeout(resolve, 15));
      typed.fire();

      await expect(pending).resolves.toEqual({ status: 'typed' });
      expect(listen.mock.calls[0]![0]!.signal!.aborted).toBe(true);
    });

    it('corta también ask', async () => {
      const ask = vi.fn(async ({ signal }: { signal?: AbortSignal }) => untilAborted(signal));
      const { a } = setup({ ask });
      await a.start();
      const typed = manualTypedInput();

      const pending = a.ask({ question: '¿Cuál?', options: [{ label: 'Una' }, { label: 'Otra' }], typedInput: typed.typedInput });
      await new Promise((resolve) => setTimeout(resolve, 15));
      typed.fire();

      await expect(pending).resolves.toEqual({ status: 'typed' });
    });

    it('sin mensajes escritos devuelve lo que se oyó y deja de vigilar', async () => {
      const { a } = setup();
      await a.start();
      const typed = manualTypedInput();

      await expect(a.listen({ typedInput: typed.typedInput })).resolves.toEqual({ status: 'ok', text: 'hola' });
      expect(typed.watching()?.aborted).toBe(true);
    });

    it('si el host no puede vigilar lo escrito, la escucha sigue como siempre', async () => {
      const { a } = setup();
      await a.start();
      const typedInput: TypedInput = { next: async () => Promise.reject(new Error('sin transcript')) };

      await expect(a.listen({ typedInput })).resolves.toEqual({ status: 'ok', text: 'hola' });
    });

    it('la cancelación del cliente sigue siendo un error, no un mensaje escrito', async () => {
      const listen = async ({ signal }: { signal?: AbortSignal } = {}) => untilAborted(signal);
      const { a } = setup({ listen });
      await a.start();
      const controller = new AbortController();

      const pending = a.listen({ signal: controller.signal, typedInput: manualTypedInput().typedInput });
      await new Promise((resolve) => setTimeout(resolve, 15));
      controller.abort();

      await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
    });
  });

  describe('escucha armada tras speak', () => {
    /** Listen que registra cuándo se arma y se desarma. */
    function armableListen(log: string[]): Listen {
      return Object.assign(
        async () => {
          log.push('listen');
          return { status: 'ok' as const, text: 'hola' };
        },
        {
          arm: () => {
            log.push('arm');
          },
          disarm: () => {
            log.push('disarm');
          },
          open: () => {
            log.push('open');
          },
          close: async () => {
            log.push('close');
          },
        },
      );
    }

    function setupArmable(speak?: Speak) {
      const log: string[] = [];
      const session = setup({
        listen: armableListen(log),
        speak:
          speak ??
          (async () => {
            log.push('speak');
          }),
      });
      return { ...session, log };
    }

    it('en modo texto, start no abre el micrófono y speak no lo arma', async () => {
      const { a, log } = setupArmable();

      await expect(a.start({ input: 'text' })).resolves.toEqual({ status: 'started' });
      await expect(a.speak({ text: 'Hola' })).resolves.toEqual({ status: 'ok' });

      expect(log).toContain('speak');
      expect(log).not.toContain('open');
      expect(log).not.toContain('arm');
      await expect(a.listen()).resolves.toEqual({ status: 'input_paused' });
    });

    it('start sin input conserva el modo texto', async () => {
      const { a, log } = setupArmable();
      await a.start({ input: 'text' });

      await a.start();

      expect(log).not.toContain('open');
      await expect(a.listen()).resolves.toEqual({ status: 'input_paused' });
    });

    it('si otro chat tiene la voz, start con input text no cambia el modo', async () => {
      const { a, b, log } = setupArmable();
      await a.start();
      await expect(b.start({ input: 'text' })).resolves.toMatchObject({ status: 'busy' });
      await a.end();

      await b.start();

      expect(log).toEqual(['open', 'close', 'open']);
    });

    it('start abre el micrófono, salvo si otro chat tiene la voz', async () => {
      const { a, b, log } = setupArmable();

      await a.start();
      await expect(b.start()).resolves.toMatchObject({ status: 'busy' });

      expect(log).toEqual(['open']);
    });

    it('speak desarma, habla con el micrófono abierto y arma al terminar', async () => {
      const { a, log } = setupArmable();
      await a.start();
      log.length = 0;

      await expect(a.speak({ text: 'Hola.' })).resolves.toEqual({ status: 'ok' });

      expect(log).toEqual(['disarm', 'open', 'speak', 'arm']);
    });

    it('speak con listenAfter: false no arma', async () => {
      const { a, log } = setupArmable();
      await a.start();
      log.length = 0;

      await a.speak({ text: 'Hasta luego.', listenAfter: false });

      expect(log).toEqual(['disarm', 'open', 'speak']);
    });

    it('speak no arma si falla', async () => {
      const { a, log } = setupArmable(async () => {
        throw new VoiceError('PLAYBACK_FAILED', 'sin altavoz');
      });
      await a.start();

      await expect(a.speak({ text: 'Hola.' })).rejects.toMatchObject({ code: 'PLAYBACK_FAILED' });
      expect(log).not.toContain('arm');
    });

    it('speak cierra el micrófono sin abrirlo ni armar si otro chat tiene la voz', async () => {
      const { a, b, log } = setupArmable();
      await a.start();
      log.length = 0;

      await expect(b.speak({ text: 'Hola.' })).resolves.toMatchObject({ status: 'paused' });
      expect(log).toEqual(['disarm', 'close']);
    });

    it('cierra el micrófono si otro chat toma la voz durante una operación', async () => {
      const { a, b, log } = setupArmable(async ({ signal }) => {
        await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
      });
      await a.start();

      const pending = a.speak({ text: 'Hola.' });
      await new Promise((resolve) => setTimeout(resolve, 15));
      await b.start({ takeover: true });

      await expect(pending).resolves.toMatchObject({ status: 'paused' });
      expect(log).toContain('close');
      expect(log).not.toContain('arm');
    });

    it('listen recoge lo armado si la voz sigue siendo de este chat', async () => {
      const { a, log } = setupArmable();
      await a.start();
      await a.speak({ text: 'Hola.' });
      log.length = 0;

      await a.listen();

      expect(log).toEqual(['listen']);
    });

    it('listen cierra el micrófono si otro chat usó la voz entretanto', async () => {
      const { a, b, log } = setupArmable();
      await a.start();
      await a.speak({ text: 'Hola.' });
      await b.start({ takeover: true });
      await b.end();
      log.length = 0;

      await a.listen();

      expect(log).toEqual(['close', 'listen']);
    });

    it('ask desarma y abre el micrófono; end lo cierra', async () => {
      const { a, log } = setupArmable();
      await a.start();
      log.length = 0;

      await a.ask({ question: '¿Sí?', options: [{ label: 'Sí' }, { label: 'No' }] });
      expect(log).toEqual(['disarm', 'open']);

      await a.end();
      expect(log).toEqual(['disarm', 'open', 'close']);
    });
  });

  describe('end', () => {
    it('libera la voz para que otro chat la tome sin preguntar', async () => {
      const { a, b } = setup();
      await a.start();
      await a.end();

      await expect(b.start()).resolves.toEqual({ status: 'started' });
    });
  });

  describe('recursos de los proveedores', () => {
    it('start los prepara sin esperar a que terminen', async () => {
      const whisper = fakeResource(() => new Promise<void>(() => {}));
      const { a } = setup({ resources: { a: [whisper] } });

      await expect(a.start()).resolves.toEqual({ status: 'started' });
      expect(whisper.warmUp).toHaveBeenCalledTimes(1);
    });

    it('en voz, start prepara también los de entrada', async () => {
      const tts = fakeResource();
      const whisper = fakeResource();
      const { a } = setup({ resources: { a: [tts] }, inputResources: { a: [whisper] } });

      await a.start();

      expect(tts.warmUp).toHaveBeenCalledTimes(1);
      expect(whisper.warmUp).toHaveBeenCalledTimes(1);
    });

    it('en modo texto, start prepara la voz pero no el STT', async () => {
      const tts = fakeResource();
      const whisper = fakeResource();
      const { a } = setup({ resources: { a: [tts] }, inputResources: { a: [whisper] } });

      await a.start({ input: 'text' });

      expect(tts.warmUp).toHaveBeenCalledTimes(1);
      expect(whisper.warmUp).not.toHaveBeenCalled();
    });

    it('si el host pasó a texto, start sin input prepara también los de entrada', async () => {
      const tts = fakeResource();
      const whisper = fakeResource();
      const { a } = setup({ resources: { a: [tts] }, inputResources: { a: [whisper] } });
      await a.setInputMode('text');

      await a.start();

      expect(whisper.warmUp).toHaveBeenCalledTimes(1);
    });

    it('al pasar de voz a texto, start libera los de entrada y conserva la voz', async () => {
      const tts = fakeResource();
      const whisper = fakeResource();
      const { a } = setup({ resources: { a: [tts] }, inputResources: { a: [whisper] } });
      await a.start();

      await a.start({ input: 'text' });

      expect(whisper.release).toHaveBeenCalledTimes(1);
      expect(tts.release).not.toHaveBeenCalled();
    });

    it('al volver a voz, start prepara también el STT', async () => {
      const tts = fakeResource();
      const whisper = fakeResource();
      const { a } = setup({ resources: { a: [tts] }, inputResources: { a: [whisper] } });
      await a.start({ input: 'text' });

      await a.start({ input: 'voice' });

      expect(whisper.warmUp).toHaveBeenCalledTimes(1);
    });

    it('un fallo al prepararlos no rompe start', async () => {
      const whisper = fakeResource(async () => {
        throw new VoiceError('MODEL_MISSING', 'sin modelo');
      });
      const { a } = setup({ resources: { a: [whisper] } });

      await expect(a.start()).resolves.toEqual({ status: 'started' });
      await new Promise((resolve) => setImmediate(resolve));
      expect(whisper.warmUp).toHaveBeenCalledTimes(1);
    });

    it('start no los prepara si otro chat tiene la voz', async () => {
      const whisper = fakeResource();
      const { a, b } = setup({ resources: { b: [whisper] } });
      await a.start();

      await expect(b.start()).resolves.toMatchObject({ status: 'busy' });
      expect(whisper.warmUp).not.toHaveBeenCalled();
    });

    it('acepta recursos sin ciclo de vida', async () => {
      const { a } = setup({ resources: { a: [{}] } });
      await expect(a.start()).resolves.toEqual({ status: 'started' });
      await expect(a.end()).resolves.toBeUndefined();
    });

    it('end los libera', async () => {
      const whisper = fakeResource();
      const { a } = setup({ resources: { a: [whisper] } });
      await a.start();

      await a.end();

      expect(whisper.release).toHaveBeenCalledTimes(1);
    });

    it('se liberan al descubrir que otro chat tiene la voz', async () => {
      const whisper = fakeResource();
      const { a, b } = setup({ resources: { b: [whisper] } });
      await a.start();

      await expect(b.listen()).resolves.toMatchObject({ status: 'paused' });
      expect(whisper.release).toHaveBeenCalledTimes(1);
    });

    it('se liberan cuando otro chat toma la voz durante una operación', async () => {
      const whisper = fakeResource();
      const { a, b } = setup({
        listen: ({ signal } = {}) => untilAborted(signal),
        resources: { a: [whisper] },
      });
      await a.start();

      const pending = a.listen();
      await new Promise((resolve) => setTimeout(resolve, 15));
      await b.start({ takeover: true });

      await expect(pending).resolves.toMatchObject({ status: 'paused' });
      expect(whisper.release).toHaveBeenCalledTimes(1);
    });

    it('no se liberan si la operación termina sin perder la voz', async () => {
      const whisper = fakeResource();
      const { a } = setup({ resources: { a: [whisper] } });
      await a.start();

      await a.listen();
      await a.speak({ text: 'hola' });

      expect(whisper.release).not.toHaveBeenCalled();
    });

    describe('con margen tras end', () => {
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

      it('end los mantiene durante el margen y los libera al vencer', async () => {
        const whisper = fakeResource();
        const { a } = setup({ resources: { a: [whisper] }, releaseDelayMs: 30 });
        await a.start();

        await a.end();
        expect(whisper.release).not.toHaveBeenCalled();

        await wait(80);
        expect(whisper.release).toHaveBeenCalledTimes(1);
      });

      it('retomar la voz en este chat dentro del margen evita liberarlos', async () => {
        const whisper = fakeResource();
        const { a } = setup({ resources: { a: [whisper] }, releaseDelayMs: 30 });
        await a.start();
        await a.end();

        await a.start();
        await wait(80);

        expect(whisper.release).not.toHaveBeenCalled();
      });

      it('una operación de voz dentro del margen también lo anula', async () => {
        const whisper = fakeResource();
        const { a } = setup({ resources: { a: [whisper] }, releaseDelayMs: 30 });
        await a.start();
        await a.end();

        await a.listen();
        await wait(80);

        expect(whisper.release).not.toHaveBeenCalled();
      });

      it('se liberan al momento si otro chat toma la voz durante el margen', async () => {
        const whisper = fakeResource();
        const { a, b } = setup({ resources: { a: [whisper] }, releaseDelayMs: 10_000 });
        await a.start();
        await a.end();

        await b.start();
        await wait(40);

        expect(whisper.release).toHaveBeenCalledTimes(1);
      });
    });

    describe('sin usar la voz', () => {
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

      it('se liberan si tras start no llega ninguna operación en el plazo', async () => {
        const whisper = fakeResource();
        const { a } = setup({ resources: { a: [whisper] }, idleReleaseMs: 30 });
        await a.start();

        await wait(80);

        expect(whisper.release).toHaveBeenCalledTimes(1);
      });

      it('en modo texto, tras liberarlos por inactividad, speak vuelve a preparar solo la voz', async () => {
        const tts = fakeResource();
        const whisper = fakeResource();
        const { a } = setup({ resources: { a: [tts] }, inputResources: { a: [whisper] }, idleReleaseMs: 30 });
        await a.start({ input: 'text' });

        await wait(80);
        expect(tts.release).toHaveBeenCalledTimes(1);
        expect(whisper.release).toHaveBeenCalledTimes(1);
        await a.speak({ text: 'Hola' });

        expect(tts.warmUp).toHaveBeenCalledTimes(2);
        expect(whisper.warmUp).not.toHaveBeenCalled();
      });

      it('cada operación reinicia el plazo', async () => {
        const whisper = fakeResource();
        const { a } = setup({ resources: { a: [whisper] }, idleReleaseMs: 100 });
        await a.start();

        await wait(60);
        await a.listen();
        await wait(60);
        expect(whisper.release).not.toHaveBeenCalled();

        await wait(150);
        expect(whisper.release).toHaveBeenCalledTimes(1);
      });

      it('no se liberan mientras dura una operación larga', async () => {
        const whisper = fakeResource();
        const { a } = setup({
          listen: ({ signal } = {}) => untilAborted(signal),
          resources: { a: [whisper] },
          idleReleaseMs: 30,
        });
        await a.start();
        const controller = new AbortController();

        const pending = a.listen({ signal: controller.signal });
        await wait(80);
        expect(whisper.release).not.toHaveBeenCalled();

        controller.abort();
        await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
      });

      it('la siguiente operación los vuelve a preparar', async () => {
        const whisper = fakeResource();
        const { a } = setup({ resources: { a: [whisper] }, idleReleaseMs: 30 });
        await a.start();
        await wait(80);
        expect(whisper.release).toHaveBeenCalledTimes(1);

        await a.speak({ text: 'hola' });

        expect(whisper.warmUp).toHaveBeenCalledTimes(2);
      });

      it('una operación no los vuelve a preparar si no se liberaron', async () => {
        const whisper = fakeResource();
        const { a } = setup({ resources: { a: [whisper] }, idleReleaseMs: 10_000 });
        await a.start();

        await a.listen();
        await a.speak({ text: 'hola' });

        expect(whisper.warmUp).toHaveBeenCalledTimes(1);
      });

      it('tras end manda el margen de end, no el de inactividad', async () => {
        const whisper = fakeResource();
        const { a } = setup({ resources: { a: [whisper] }, releaseDelayMs: 10_000, idleReleaseMs: 30 });
        await a.start();

        await a.end();
        await wait(80);

        expect(whisper.release).not.toHaveBeenCalled();
      });

      it('desactivado por defecto', async () => {
        const whisper = fakeResource();
        const { a } = setup({ resources: { a: [whisper] } });
        await a.start();

        await wait(40);

        expect(whisper.release).not.toHaveBeenCalled();
      });
    });
  });

  describe('dispose', () => {
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    it('libera los recursos al momento aunque haya margen tras end', async () => {
      const whisper = fakeResource();
      const { a } = setup({ resources: { a: [whisper] }, releaseDelayMs: 10_000 });
      await a.start();
      await a.end();

      await a.dispose();

      expect(whisper.release).toHaveBeenCalledTimes(1);
    });

    it('anula la liberación diferida: no los libera dos veces', async () => {
      const whisper = fakeResource();
      const { a } = setup({ resources: { a: [whisper] }, releaseDelayMs: 30, idleReleaseMs: 30 });
      await a.start();
      await a.end();

      await a.dispose();
      await wait(80);

      expect(whisper.release).toHaveBeenCalledTimes(1);
    });

    it('cierra el micrófono', async () => {
      const close = vi.fn(async () => {});
      const listen: Listen = Object.assign(async () => ({ status: 'ok' as const, text: 'hola' }), { close });
      const { a } = setup({ listen });
      await a.start();

      await a.dispose();

      expect(close).toHaveBeenCalled();
    });

    it('no suelta la reserva: la sesión que la sustituye la comparte', async () => {
      const { a, b } = setup();
      await a.start();

      await a.dispose();

      await expect(b.start()).resolves.toMatchObject({ status: 'busy' });
    });
  });

  describe('elección del micrófono', () => {
    /** Sesión con micrófonos que se conectan y desconectan; el log dice qué micrófono abre y escucha. */
    function setupMicrophones(
      initial: readonly string[],
      behaviour: { listen?: () => Promise<ListenResult>; ask?: Ask } = {},
    ) {
      let connected = [...initial];
      const microphone = createMicrophoneSelection({ list: async () => connected });
      const log: string[] = [];
      const listen: Listen = Object.assign(
        async () => {
          log.push(`listen ${microphone.chosen()}`);
          return behaviour.listen ? behaviour.listen() : { status: 'ok' as const, text: 'hola' };
        },
        {
          arm: () => {
            log.push('arm');
          },
          disarm: () => {},
          open: () => {
            log.push(`open ${microphone.chosen()}`);
          },
          close: async () => {
            log.push('close');
          },
        },
      );
      const session = createVoiceSession({
        lock: createMemoryLockHub().lockFor('Proyecto A'),
        checkIntervalMs: 5,
        listen,
        speak: async () => {
          log.push('speak');
        },
        ask:
          behaviour.ask ??
          (async () => {
            log.push('ask');
            return { status: 'no_answer' };
          }),
        microphone,
      });
      return {
        session,
        log,
        disconnect: (name: string) => {
          connected = connected.filter((candidate) => candidate !== name);
        },
      };
    }

    const micGone = () => new VoiceError('MIC_UNAVAILABLE', 'ffmpeg dejó de capturar el micrófono ":AirPods" (código 251).');

    it('start con varios micrófonos pide elegir uno y no abre ninguno', async () => {
      const { session, log } = setupMicrophones(['MacBook Air', 'AirPods']);

      await expect(session.start()).resolves.toEqual({
        status: 'started',
        chooseMicrophone: { available: ['MacBook Air', 'AirPods'] },
      });
      expect(log).toEqual([]);
    });

    it('en modo texto, start no pregunta por el micrófono ni abre ninguno', async () => {
      const { session, log } = setupMicrophones(['MacBook Air', 'AirPods']);

      await expect(session.start({ input: 'text' })).resolves.toEqual({ status: 'started' });
      expect(log).toEqual(['close']);
    });

    it('si el host pasó a texto, start sin input sigue preguntando por el micrófono', async () => {
      const { session, log } = setupMicrophones(['MacBook Air', 'AirPods']);
      await session.setInputMode('text');

      await expect(session.start()).resolves.toEqual({
        status: 'started',
        chooseMicrophone: { available: ['MacBook Air', 'AirPods'] },
      });
      expect(log).toEqual(['close']);
    });

    it('tras end, start sin input vuelve a la voz y pide micrófono', async () => {
      const { session } = setupMicrophones(['MacBook Air', 'AirPods']);
      await session.start({ input: 'text' });
      await session.end();

      await expect(session.start()).resolves.toEqual({
        status: 'started',
        chooseMicrophone: { available: ['MacBook Air', 'AirPods'] },
      });
    });

    it('al volver a voz con varios micrófonos, start pide elegir uno', async () => {
      const { session } = setupMicrophones(['MacBook Air', 'AirPods']);
      await session.start({ input: 'text' });

      await expect(session.start({ input: 'voice' })).resolves.toEqual({
        status: 'started',
        chooseMicrophone: { available: ['MacBook Air', 'AirPods'] },
      });
    });

    it('al volver a voz con un solo micrófono, start lo abre', async () => {
      const { session, log } = setupMicrophones(['MacBook Air']);
      await session.start({ input: 'text' });

      await expect(session.start({ input: 'voice' })).resolves.toEqual({ status: 'started' });
      expect(log.at(-1)).toBe('open MacBook Air');
    });

    it('start con un solo micrófono lo usa sin preguntar', async () => {
      const { session, log } = setupMicrophones(['MacBook Air']);

      await expect(session.start()).resolves.toEqual({ status: 'started' });
      expect(log).toEqual(['close', 'open MacBook Air']);
    });

    it('mientras no se elija, listen y ask piden elegir sin escuchar ni hablar', async () => {
      const { session, log } = setupMicrophones(['MacBook Air', 'AirPods']);
      await session.start();

      await expect(session.listen()).resolves.toEqual({
        status: 'choose_microphone',
        available: ['MacBook Air', 'AirPods'],
      });
      await expect(
        session.ask({ question: '¿Seguimos?', options: [{ label: 'Sí' }, { label: 'No' }] }),
      ).resolves.toMatchObject({ status: 'choose_microphone' });
      expect(log).toEqual([]);
    });

    it('mientras no se elija, speak habla pero no abre ni arma el micrófono', async () => {
      const { session, log } = setupMicrophones(['MacBook Air', 'AirPods']);
      await session.start();

      await expect(session.speak({ text: 'Se ha desconectado el micrófono.' })).resolves.toEqual({ status: 'ok' });
      expect(log).toEqual(['speak']);
    });

    it('selectMicrophone cierra el micrófono abierto y abre el elegido', async () => {
      const { session, log } = setupMicrophones(['MacBook Air', 'AirPods']);
      await session.start();

      await expect(session.selectMicrophone('AirPods')).resolves.toEqual({ status: 'ok', microphone: 'AirPods' });
      await session.listen();

      expect(log).toEqual(['close', 'open AirPods', 'listen AirPods']);
    });

    it('selectMicrophone con un nombre que no está no toca el micrófono', async () => {
      const { session, log } = setupMicrophones(['MacBook Air', 'AirPods']);
      await session.start();

      await expect(session.selectMicrophone('iPhone')).resolves.toEqual({
        status: 'not_found',
        available: ['MacBook Air', 'AirPods'],
      });
      expect(log).toEqual([]);
    });

    it('si el elegido se desconecta, listen pide elegir otro en lugar de fallar', async () => {
      let failing = false;
      const { session, log, disconnect } = setupMicrophones(['MacBook Air', 'AirPods'], {
        listen: async () => {
          if (failing) throw micGone();
          return { status: 'ok', text: 'hola' };
        },
      });
      await session.start();
      await session.selectMicrophone('AirPods');
      failing = true;
      disconnect('AirPods');
      log.length = 0;

      await expect(session.listen()).resolves.toEqual({
        status: 'choose_microphone',
        available: ['MacBook Air'],
        lost: 'AirPods',
      });
      expect(log).toEqual(['listen AirPods', 'close']);

      // El aviso de la desconexión suena, pero sin volver a abrir el micrófono hasta que se elija otro.
      await session.speak({ text: 'Se ha desconectado AirPods.', listenAfter: false });
      failing = false;
      await session.selectMicrophone('MacBook Air');
      await session.listen();
      expect(log).toEqual(['listen AirPods', 'close', 'speak', 'close', 'open MacBook Air', 'listen MacBook Air']);
    });

    it('si el elegido se desconecta durante ask, también pide elegir otro', async () => {
      const { session, disconnect } = setupMicrophones(['MacBook Air', 'AirPods'], {
        ask: async () => {
          throw micGone();
        },
      });
      await session.start();
      await session.selectMicrophone('AirPods');
      disconnect('AirPods');

      await expect(
        session.ask({ question: '¿Seguimos?', options: [{ label: 'Sí' }, { label: 'No' }] }),
      ).resolves.toEqual({ status: 'choose_microphone', available: ['MacBook Air'], lost: 'AirPods' });
    });

    it('si el micrófono falla pero sigue conectado, el error llega tal cual', async () => {
      const { session } = setupMicrophones(['MacBook Air', 'AirPods'], {
        listen: async () => {
          throw micGone();
        },
      });
      await session.start();
      await session.selectMicrophone('AirPods');

      await expect(session.listen()).rejects.toMatchObject({ code: 'MIC_UNAVAILABLE' });
    });

    it('otros errores no se confunden con una desconexión', async () => {
      const { session, disconnect } = setupMicrophones(['MacBook Air', 'AirPods'], {
        listen: async () => {
          throw new VoiceError('PROVIDER_FAILED', 'whisper-cpp: se cerró');
        },
      });
      await session.start();
      await session.selectMicrophone('AirPods');
      disconnect('AirPods');

      await expect(session.listen()).rejects.toMatchObject({ code: 'PROVIDER_FAILED' });
    });

    it('cada conversación vuelve a preguntar y recomienda el micrófono de la anterior', async () => {
      const { session } = setupMicrophones(['MacBook Air', 'AirPods']);
      await session.start();
      await session.selectMicrophone('AirPods');
      await session.end();

      await expect(session.start()).resolves.toEqual({
        status: 'started',
        chooseMicrophone: { available: ['MacBook Air', 'AirPods'], last: 'AirPods' },
      });
    });

    it('sin selección de micrófono, selectMicrophone es un error de configuración', async () => {
      const { a } = setup();
      await expect(a.selectMicrophone('AirPods')).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    });
  });

  describe('cola de voz', () => {
    const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    /** Cola simulada: anota lo que recibe y no termina de sonar hasta que el test llama a `drain`. */
    function fakeQueue(log: string[]) {
      let hooks: Required<SpeechQueueHooks> | undefined;
      let sounding = false;
      let waiters: Array<() => void> = [];
      let error: VoiceError | undefined;
      const queue: SpeechQueue = {
        say: (text) => {
          log.push(`say ${text}`);
          sounding = true;
        },
        step: (text) => {
          log.push(`step ${text}`);
        },
        interrupt: () => {
          log.push('interrupt');
        },
        stop: () => {
          log.push('stop');
        },
        idle: (signal) => {
          if (!sounding) return Promise.resolve();
          return new Promise((resolve) => {
            waiters.push(resolve);
            signal?.addEventListener('abort', () => resolve(), { once: true });
          });
        },
        takeError: () => {
          const taken = error;
          error = undefined;
          return taken;
        },
      };
      return {
        factory: (given: Required<SpeechQueueHooks>) => {
          hooks = given;
          return queue;
        },
        /** Termina de sonar todo lo encolado. */
        drain: (outcome: PlaybackOutcome = 'ok') => {
          sounding = false;
          const resolved = waiters;
          waiters = [];
          for (const resolve of resolved) resolve();
          hooks?.onIdle(outcome);
        },
        fail: (failure: VoiceError) => {
          error = failure;
        },
      };
    }

    function setupQueue(options: { ask?: Ask; endDrainLimitMs?: number } = {}) {
      const log: string[] = [];
      const fake = fakeQueue(log);
      const listen: Listen = Object.assign(
        async () => {
          log.push('listen');
          return { status: 'ok' as const, text: 'hola' };
        },
        {
          arm: () => {
            log.push('arm');
          },
          disarm: () => {
            log.push('disarm');
          },
          open: () => {},
          close: async () => {},
        },
      );
      const session = createVoiceSession({
        lock: createMemoryLockHub().lockFor('Proyecto A'),
        checkIntervalMs: 5,
        listen,
        speak: async () => {
          log.push('speak bloqueante');
        },
        ask: options.ask ?? (async () => ({ status: 'no_answer' })),
        speechQueue: fake.factory,
        endDrainLimitMs: options.endDrainLimitMs,
      });
      return { session, log, ...fake };
    }

    it('speak encola el texto y devuelve ok antes de que termine de sonar', async () => {
      const { session, log } = setupQueue();
      await session.start();
      await expect(session.speak({ text: 'Hola.' })).resolves.toEqual({ status: 'ok' });
      expect(log).toEqual(['disarm', 'say Hola.']);
    });

    it('speak rechaza un texto sin nada que decir y no encola nada', async () => {
      const { session, log } = setupQueue();
      await session.start();
      await expect(session.speak({ text: '...' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      expect(log.filter((entry) => entry.startsWith('say'))).toEqual([]);
    });

    it('listen espera a que la cola termine de sonar', async () => {
      const { session, log, drain } = setupQueue();
      await session.start();
      await session.speak({ text: 'Hola.', listenAfter: false });
      const heard = session.listen();
      await flush();
      expect(log).not.toContain('listen');
      drain();
      await expect(heard).resolves.toEqual({ status: 'ok', text: 'hola' });
      expect(log).toContain('listen');
    });

    it('speak arma el micrófono cuando la cola se vacía, no antes', async () => {
      const { session, log, drain } = setupQueue();
      await session.start();
      await session.speak({ text: 'Hola.' });
      expect(log).not.toContain('arm');
      drain();
      expect(log).toEqual(['disarm', 'say Hola.', 'arm']);
    });

    it('con listenAfter: false o en modo texto, la cola vacía no arma el micrófono', async () => {
      const { session, log, drain } = setupQueue();
      await session.start();
      await session.speak({ text: 'Hola.', listenAfter: false });
      drain();
      await session.start({ input: 'text' });
      await session.speak({ text: 'Adiós.' });
      drain();
      expect(log).not.toContain('arm');
    });

    it('los pasos llegan a la cola solo durante la conversación y mientras no se escucha', async () => {
      const { session, log, drain } = setupQueue();
      session.step('antes de empezar');
      await session.start();
      session.step('trabajando');
      await session.speak({ text: 'Hola.' });
      drain();
      session.step('con el micrófono armado');
      await session.listen();
      session.step('tras escuchar');
      await session.end();
      session.step('tras terminar');
      expect(log.filter((entry) => entry.startsWith('step'))).toEqual(['step trabajando', 'step tras escuchar']);
    });

    it('durante ask los pasos no llegan a la cola', async () => {
      let session: VoiceSession | undefined;
      const fixture = setupQueue({
        ask: async () => {
          session?.step('durante ask');
          return { status: 'no_answer' };
        },
      });
      session = fixture.session;
      await session.start();
      await session.ask({ question: '¿Seguimos?', options: [{ label: 'Sí' }, { label: 'No' }] });
      expect(fixture.log).not.toContain('step durante ask');
    });

    it('interrupt llega a la cola', async () => {
      const { session, log } = setupQueue();
      await session.start();
      session.interrupt();
      expect(log).toEqual(['interrupt']);
    });

    it('el siguiente speak o listen devuelve el error de la cola, una sola vez', async () => {
      const { session, fail, drain } = setupQueue();
      await session.start();
      fail(new VoiceError('PROVIDER_FAILED', 'sin voz'));
      await expect(session.speak({ text: 'Hola.', listenAfter: false })).rejects.toMatchObject({ code: 'PROVIDER_FAILED' });
      await expect(session.speak({ text: 'Hola.', listenAfter: false })).resolves.toEqual({ status: 'ok' });
      drain();
      fail(new VoiceError('PLAYBACK_FAILED', 'sin altavoz'));
      await expect(session.listen()).rejects.toMatchObject({ code: 'PLAYBACK_FAILED' });
    });

    it('end espera a que la cola termine de sonar', async () => {
      const { session, log, drain } = setupQueue();
      await session.start();
      await session.speak({ text: 'Aquí estaré.', listenAfter: false });
      let ended = false;
      const ending = session.end().then(() => {
        ended = true;
      });
      await flush();
      expect(ended).toBe(false);
      drain();
      await ending;
      expect(log).not.toContain('stop');
    });

    it('end corta la cola si sigue sonando pasado el límite', async () => {
      const { session, log } = setupQueue({ endDrainLimitMs: 20 });
      await session.start();
      await session.speak({ text: 'Una respuesta muy larga.', listenAfter: false });
      await session.end();
      expect(log).toContain('stop');
    });

    it('speak con wait: true resuelve tras sonar, y abortarlo corta la cola', async () => {
      const { session, log, drain } = setupQueue();
      await session.start();
      let spoken = false;
      const speaking = session.speak({ text: 'Hola.', listenAfter: false, wait: true }).then(() => {
        spoken = true;
      });
      await flush();
      expect(spoken).toBe(false);
      drain();
      await speaking;

      const controller = new AbortController();
      const cut = session.speak({ text: 'Otra frase.', listenAfter: false, wait: true, signal: controller.signal });
      await flush();
      controller.abort();
      await cut;
      expect(log).toContain('stop');
    });

    it('ask tras speak no arma el micrófono antes de leer la pregunta', async () => {
      let armed = false;
      const armedDuringAsk: boolean[] = [];
      const listen: Listen = Object.assign(async () => ({ status: 'no_speech' as const }), {
        arm: () => {
          armed = true;
        },
        disarm: () => {
          armed = false;
        },
        open: () => {},
        close: async () => {},
      });
      const player: AudioPlayer = { play: () => new Promise<void>((resolve) => setTimeout(resolve, 5)) };
      const tts: TextToSpeech = {
        id: 'falso',
        synthesize: async (text) => ({ data: new TextEncoder().encode(text), mimeType: 'audio/wav' }),
      };
      const session = createVoiceSession({
        lock: createMemoryLockHub().lockFor('Proyecto A'),
        checkIntervalMs: 5,
        listen,
        speak: async () => {},
        ask: async () => {
          armedDuringAsk.push(armed);
          return { status: 'no_answer' };
        },
        speechQueue: (hooks) => createSpeechQueue({ tts, player, ...hooks, settleMs: 0 }),
      });
      await session.start();
      await session.speak({ text: 'Le cuento lo que encontré.' });
      await session.ask({ question: '¿Seguimos?', options: [{ label: 'Sí' }, { label: 'No' }] });
      expect(armedDuringAsk).toEqual([false]);
    });

    it('un speak nuevo no deja que el anterior arme el micrófono mientras suena', async () => {
      const { session, log, drain } = setupQueue();
      await session.start();
      await session.speak({ text: 'Primera respuesta.' });
      const speaking = session.speak({ text: 'Segunda respuesta.', listenAfter: false });
      drain();
      await speaking;
      drain();
      expect(log).not.toContain('arm');
    });

    it('tras interrupt, la cola vacía no arma el micrófono y los pasos siguen sonando', async () => {
      const { session, log, drain } = setupQueue();
      await session.start();
      await session.speak({ text: 'Una respuesta larga.' });
      session.interrupt();
      drain();
      session.step('Reviso lo que escribió');
      expect(log).not.toContain('arm');
      expect(log).toContain('step Reviso lo que escribió');
    });

    it('interrupt con el micrófono ya armado lo desarma y deja sonar los pasos', async () => {
      const { session, log, drain } = setupQueue();
      await session.start();
      await session.speak({ text: 'Una respuesta.' });
      drain();
      expect(log).toContain('arm');
      session.interrupt();
      session.step('Reviso lo que escribió');
      expect(log).toContain('disarm');
      expect(log).toContain('step Reviso lo que escribió');
    });

    it('mientras listen espera a que la cola calle, no se aceptan pasos nuevos', async () => {
      const { session, log, drain } = setupQueue();
      await session.start();
      await session.speak({ text: 'Hola.', listenAfter: false });
      const heard = session.listen();
      await flush();
      session.step('Un agente en segundo plano');
      drain();
      await heard;
      expect(log).not.toContain('step Un agente en segundo plano');
    });

    it('si otro chat toma la voz mientras suena la cola, se corta y el siguiente speak devuelve paused', async () => {
      const hub = createMemoryLockHub();
      const signals: AbortSignal[] = [];
      const player: AudioPlayer = {
        play: (_clip, { signal } = {}) =>
          new Promise<void>((_, reject) => {
            if (signal) signals.push(signal);
            signal?.addEventListener('abort', () => reject(new VoiceError('ABORTED', 'cancelado')), { once: true });
          }),
      };
      const tts: TextToSpeech = {
        id: 'falso',
        synthesize: async (text) => ({ data: new TextEncoder().encode(text), mimeType: 'audio/wav' }),
      };
      const sessionFor = (label: string) =>
        createVoiceSession({
          lock: hub.lockFor(label),
          checkIntervalMs: 5,
          listen: async () => ({ status: 'no_speech' }),
          speak: async () => {},
          ask: async () => ({ status: 'no_answer' }),
          speechQueue: (hooks) => createSpeechQueue({ tts, player, ...hooks }),
        });
      const a = sessionFor('Proyecto A');
      const b = sessionFor('Proyecto B');
      await a.start();
      await a.speak({ text: 'Primera frase larga.\nSegunda frase larga.', listenAfter: false });
      await flush();
      expect(signals).toHaveLength(1);

      await b.start({ takeover: true });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(signals[0]?.aborted).toBe(true);
      expect(signals).toHaveLength(1);
      await expect(a.speak({ text: 'Hola.' })).resolves.toMatchObject({ status: 'paused' });
    });
  });
});
