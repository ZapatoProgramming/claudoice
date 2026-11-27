import { describe, expect, it, vi } from 'vitest';
import type { Ask } from '../../src/core/ask.js';
import { VoiceError } from '../../src/core/errors.js';
import type { Listen } from '../../src/core/listen.js';
import { createMemoryLockHub } from '../../src/core/memory-lock.js';
import type { SessionLock, TypedInput, VoiceResource } from '../../src/core/ports.js';
import type { Speak } from '../../src/core/speak.js';
import { createVoiceSession } from '../../src/core/voice-session.js';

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
    releaseDelayMs?: number;
    idleReleaseMs?: number;
  } = {},
) {
  let clock = 10 * MINUTE;
  const now = () => clock;
  const hub = createMemoryLockHub(now);
  const calls: string[] = [];

  const sessionFor = (lock: SessionLock, resources?: readonly VoiceResource[]) =>
    createVoiceSession({
      lock,
      now,
      resources,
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
    a: sessionFor(hub.lockFor('Proyecto A'), overrides.resources?.a),
    b: sessionFor(hub.lockFor('Proyecto B'), overrides.resources?.b),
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
});
