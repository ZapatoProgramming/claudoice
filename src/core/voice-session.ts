import type { Ask, AskRequest, AskResult } from './ask.js';
import { VoiceError, throwIfAborted } from './errors.js';
import type { Listen, ListenRequest, ListenResult } from './listen.js';
import type { MicrophoneChoice, MicrophoneSelector, SelectMicrophoneResult } from './microphone.js';
import type { LockOwner, SessionLock, TypedInput, VoiceResource } from './ports.js';
import { splitSentences } from './sentences.js';
import type { Speak, SpeakRequest } from './speak.js';
import type { SpeechQueue, SpeechQueueHooks } from './speech-queue.js';

export const DEFAULT_LOCK_CHECK_MS = 300;
export const DEFAULT_IDLE_CHECK_MS = 2_000;
/** Lo que `end` deja sonar la despedida antes de cortarla. */
export const DEFAULT_END_DRAIN_LIMIT_MS = 30_000;

export interface OwnerInfo {
  readonly label: string;
  readonly activeForMinutes: number;
}

/** Otro chat tomó la voz: este chat debe dejar de usar herramientas de voz. */
export interface Paused {
  readonly status: 'paused';
  readonly by?: OwnerInfo;
}

export type StartResult =
  | {
    readonly status: 'started';
    readonly tookOverFrom?: OwnerInfo;
    /** Hay varios micrófonos: el usuario elige uno con `selectMicrophone` antes de que se le escuche. */
    readonly chooseMicrophone?: MicrophoneChoice;
  }
  | { readonly status: 'busy'; readonly owner: OwnerInfo };

/** No hay micrófono elegido (o el elegido se desconectó): hay que preguntar cuál usar antes de escuchar. */
export interface ChooseMicrophone extends MicrophoneChoice {
  readonly status: 'choose_microphone';
}

export interface Spoken {
  readonly status: 'ok';
}

export type InputMode = 'voice' | 'text';

/** El usuario está escribiendo: no es pérdida de la reserva ni fin del modo conversación. */
export interface InputPaused {
  readonly status: 'input_paused';
}

/** El usuario envió un mensaje escrito durante la escucha: el host lo entrega aparte, como si lo hubiera dicho. */
export interface Typed {
  readonly status: 'typed';
}

/** Lo que escribe el usuario corta la escucha en curso en lugar de esperar a que termine. */
export interface TypedInputRequest {
  readonly typedInput?: TypedInput;
}

export interface SessionSpeakRequest extends SpeakRequest {
  /**
   * Al terminar de hablar, abre el micrófono y hace sonar la señal sin esperar a `listen` (por defecto, sí).
   * `false` cuando no se espera respuesta: una despedida o un aviso de que Claude sigue trabajando.
   */
  readonly listenAfter?: boolean;
  /**
   * Con cola de voz, `speak` devuelve en cuanto encola. `true` espera a que termine de sonar (la conversación nativa de
   * OpenCode); entonces abortar `signal` corta la cola.
   */
  readonly wait?: boolean;
}

export interface StartOptions {
  /** Pausa la conversación por voz de otro chat para usarla aquí. */
  readonly takeover?: boolean;
  /**
   * `text`: el usuario escribe en lugar de hablar. No se pregunta por el micrófono ni se abre, y el STT no se prepara;
   * `speak` sigue disponible. `voice` vuelve a escuchar. Sin él, el modo no cambia.
   */
  readonly input?: InputMode;
}

export interface VoiceSession {
  start(options?: StartOptions): Promise<StartResult>;
  end(): Promise<void>;
  setInputMode(mode: InputMode): Promise<void>;
  listen(request?: ListenRequest & TypedInputRequest): Promise<ListenResult | Paused | InputPaused | Typed | ChooseMicrophone>;
  speak(request: SessionSpeakRequest): Promise<Spoken | Paused>;
  ask(request: AskRequest & TypedInputRequest): Promise<AskResult | Paused | InputPaused | Typed | ChooseMicrophone>;
  /** Escucha a partir de ahora por el micrófono con ese nombre. */
  selectMicrophone(name: string): Promise<SelectMicrophoneResult>;
  /** Lo que Claude está haciendo, para decirlo en voz si nada más nuevo lo sustituye. Solo durante la conversación. */
  step(text: string): void;
  /** El usuario escribió: termina la frase que suena y descarta el resto. */
  interrupt(): void;
}

/** La sesión que compone el host, que puede desecharla para sustituirla por otra (p. ej., al cambiar la configuración). */
export interface DisposableVoiceSession extends VoiceSession {
  /**
   * Cierra el micrófono, cancela los temporizadores y libera los recursos al momento, sin esperar al margen de
   * `releaseDelayMs`. No suelta la reserva: la sesión que la sustituye la comparte. Sin operaciones en curso.
   */
  dispose(): Promise<void>;
  /** Resuelve cuando la cola de voz termina de sonar. */
  drained(): Promise<void>;
}

export interface VoiceSessionOptions {
  readonly lock: SessionLock;
  readonly listen: Listen;
  readonly speak: Speak;
  readonly ask: Ask;
  /** Recursos de los proveedores que solo viven mientras este chat tiene la voz (p. ej. el modelo de Whisper). */
  readonly resources?: readonly VoiceResource[];
  /** Recursos que solo hacen falta para escuchar (el STT): no se preparan en modo texto. Se liberan con el resto. */
  readonly inputResources?: readonly VoiceResource[];
  /** Cada cuánto se comprueba, durante una operación, que la voz siga siendo de este chat. */
  readonly checkIntervalMs?: number;
  /**
   * Cuánto se mantienen los recursos tras `end` por si la voz se retoma en este chat: así no se recarga el modelo.
   * Se liberan antes si otro chat toma la voz. Por defecto 0: se liberan al momento.
   */
  readonly releaseDelayMs?: number;
  /** Cada cuánto se comprueba, durante ese margen, si otro chat tomó la voz. */
  readonly idleCheckIntervalMs?: number;
  /**
   * Tiempo sin ninguna operación de voz tras el que se liberan los recursos aunque no se llame a `end`
   * (el usuario canceló con Esc o la conversación se abandonó). La siguiente operación los vuelve a preparar.
   * Por defecto 0: desactivado.
   */
  readonly idleReleaseMs?: number;
  /** Qué micrófono escucha. Sin él, el que decida la fuente de audio y nunca se pregunta. */
  readonly microphone?: MicrophoneSelector;
  readonly now?: () => number;
  /**
   * Compone la cola de voz con la reserva de esta sesión. Con ella, `speak` encola y devuelve al momento; sin ella,
   * `speak` habla y espera a que termine de sonar.
   */
  readonly speechQueue?: (hooks: Required<SpeechQueueHooks>) => SpeechQueue;
  /** Cuánto deja `end` sonar la cola antes de cortarla. */
  readonly endDrainLimitMs?: number;
}

/**
 * Caso de uso: solo un chat usa la voz a la vez.
 * Cada operación reserva la voz (si está libre) y se corta en cuanto otro chat se la quita.
 */
export function createVoiceSession(options: VoiceSessionOptions): DisposableVoiceSession {
  const checkIntervalMs = options.checkIntervalMs ?? DEFAULT_LOCK_CHECK_MS;
  const releaseDelayMs = options.releaseDelayMs ?? 0;
  const idleCheckIntervalMs = options.idleCheckIntervalMs ?? DEFAULT_IDLE_CHECK_MS;
  const idleReleaseMs = options.idleReleaseMs ?? 0;
  const now = options.now ?? Date.now;
  const endDrainLimitMs = options.endDrainLimitMs ?? DEFAULT_END_DRAIN_LIMIT_MS;
  const { lock, microphone } = options;
  const resources = options.resources ?? [];
  const inputResources = options.inputResources ?? [];
  const allResources = [...resources, ...inputResources];
  let inputMode: InputMode = 'voice';
  /**
   * El usuario eligió escribir al empezar (`start({ input: 'text' })`): ni micrófono ni STT hasta que vuelva a la voz
   * o termine la conversación. Distinto del modo del host (`setInputMode`), que solo pausa la escucha mientras escribe.
   */
  let textOnly = false;

  /** El micrófono puede abrirse: se escucha por voz y ya se sabe cuál. */
  const micReady = () => inputMode === 'voice' && !microphone?.pending();
  const choose = (choice: MicrophoneChoice): ChooseMicrophone => ({ status: 'choose_microphone', ...choice });

  /** Si el micrófono elegido se desconectó, se pregunta por otro en lugar de terminar la conversación con un error. */
  async function orChooseMicrophone<T>(run: () => Promise<T>): Promise<T | ChooseMicrophone> {
    try {
      return await run();
    } catch (error) {
      if (!microphone || !(error instanceof VoiceError) || error.code !== 'MIC_UNAVAILABLE') throw error;
      const choice = await microphone.lost().catch(() => undefined);
      if (!choice) throw error;
      await options.listen.close?.();
      return choose(choice);
    }
  }
  let inputRevision = 0;
  let closingInput: Promise<void> = Promise.resolve();
  const captures = new Set<AbortController>();

  const setInputMode = async (mode: InputMode) => {
    inputMode = mode;
    if (mode === 'text') {
      inputRevision++;
      for (const capture of captures) capture.abort();
      // close descarta también audio armado y detiene la señal sonora.
      const previous = closingInput;
      const closing = options.listen.close?.() ?? Promise.resolve();
      closingInput = Promise.all([previous, closing]).then(() => {});
    }
    await closingInput;
  };

  async function capture<T>(signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T | InputPaused> {
    const revision = inputRevision;
    const controller = new AbortController();
    captures.add(controller);
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
      await closingInput;
      if (inputMode === 'text' || revision !== inputRevision) return { status: 'input_paused' };
      throwIfAborted(combined);
      const result = await run(combined);
      // Incluso un STT que no atienda la cancelación no puede entregar audio anterior al borrador.
      return revision === inputRevision ? result : { status: 'input_paused' };
    } catch (error) {
      if (revision !== inputRevision) return { status: 'input_paused' };
      throw error;
    } finally {
      captures.delete(controller);
    }
  }

  /** Si el host avisa de un mensaje escrito, la captura se cancela y lo que se oyera deja de valer. */
  async function interruptible<T>(
    typedInput: TypedInput | undefined,
    signal: AbortSignal | undefined,
    run: (signal: AbortSignal | undefined) => Promise<T>,
  ): Promise<T | Typed> {
    if (!typedInput) return run(signal);
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let typed = false;
    typedInput.next(controller.signal).then(
      () => {
        if (controller.signal.aborted) return;
        typed = true;
        controller.abort();
      },
      () => {
        // Si el host no puede vigilar lo que se escribe, la escucha sigue como siempre.
      },
    );
    try {
      const result = await run(combined);
      return typed ? { status: 'typed' } : result;
    } catch (error) {
      if (typed) return { status: 'typed' };
      throw error;
    } finally {
      controller.abort();
    }
  }

  let cancelDeferredRelease: (() => void) | undefined;
  /** Anula una liberación diferida pendiente: los recursos se van a volver a usar. */
  const keepResources = () => {
    cancelDeferredRelease?.();
    cancelDeferredRelease = undefined;
  };

  /** Operaciones de voz en curso: mientras haya alguna, los recursos no caducan por inactividad. */
  let active = 0;
  /** Los recursos se liberaron: la siguiente operación los vuelve a preparar sin esperar a necesitarlos. */
  let released = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const cancelIdleRelease = () => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  };

  // Sin esperar: el recurso termina de prepararse mientras Claude saluda. Si falla, el primer uso informa del error.
  /** Los recursos de entrada están preparados (o preparándose). */
  let inputWarm = false;
  const warmUpResources = () => {
    released = false;
    for (const resource of resources) resource.warmUp?.().catch(() => {});
    // Si el usuario escribe, no se escucha: preparar el STT solo ocuparía memoria.
    if (textOnly) return;
    inputWarm = true;
    for (const resource of inputResources) resource.warmUp?.().catch(() => {});
  };
  const releaseResources = async () => {
    keepResources();
    cancelIdleRelease();
    released = true;
    inputWarm = false;
    await Promise.allSettled(allResources.map((resource) => resource.release?.()));
  };

  /** Si la conversación se abandona sin `end`, el modelo no se queda en memoria mientras el chat siga abierto. */
  const releaseWhenIdle = () => {
    cancelIdleRelease();
    if (idleReleaseMs <= 0 || allResources.length === 0 || active > 0) return;
    idleTimer = setTimeout(() => void releaseResources(), idleReleaseMs);
  };

  /** Tras `end`: mantiene los recursos durante el margen por si la voz se retoma aquí, salvo que otro chat la tome. */
  const releaseResourcesLater = async () => {
    cancelIdleRelease();
    if (releaseDelayMs <= 0 || allResources.length === 0) return releaseResources();
    keepResources();

    const timer = setTimeout(() => void releaseResources(), releaseDelayMs);
    const watcher = setInterval(() => {
      Promise.all([lock.owner(), lock.isMine()]).then(
        ([owner, mine]) => {
          // Otro chat cargará su propio modelo: mantener este solo duplicaría la memoria.
          if (owner && !mine && cancelDeferredRelease === cancel) void releaseResources();
        },
        () => {
          // Un fallo puntual al leer la reserva no adelanta la liberación; el temporizador sigue en pie.
        },
      );
    }, idleCheckIntervalMs);
    const cancel = () => {
      clearTimeout(timer);
      clearInterval(watcher);
    };
    cancelDeferredRelease = cancel;
  };

  const info = (owner: LockOwner): OwnerInfo => ({
    label: owner.label,
    activeForMinutes: Math.max(0, Math.floor((now() - owner.since) / 60_000)),
  });
  const paused = (owner: LockOwner | null): Paused => (owner ? { status: 'paused', by: info(owner) } : { status: 'paused' });

  /** De `start` a `end`: fuera de la conversación, los pasos no suenan. */
  let conversing = false;
  /** El micrófono graba o va a grabar (armado, escuchando o esperando a que la cola calle): los pasos no suenan. */
  let capturing = false;
  /** La sesión armó el micrófono al vaciarse la cola y nadie ha recogido aún lo grabado. */
  let armed = false;
  /** El último `speak` pidió escuchar en cuanto la cola termine de sonar. */
  let listenAfterIdle = false;

  // Cada frase suena con la voz reservada, como cualquier otra operación: si otro chat la toma, la cola se corta.
  const queue = options.speechQueue?.({
    guard: async (play) => (isPaused(await exclusive(undefined, play)) ? 'paused' : 'ok'),
    onIdle: (outcome) => {
      const arm = outcome === 'ok' && listenAfterIdle && micReady();
      listenAfterIdle = false;
      if (!arm) return;
      // El usuario oye la señal en cuanto Claude calla, sin esperar a que el modelo pida `listen`.
      capturing = true;
      armed = true;
      options.listen.arm?.();
    },
  });

  /** Un fallo de la cola ocurrió después de que `speak` devolviera: lo informa la siguiente operación. */
  const throwQueueError = () => {
    const error = queue?.takeError();
    if (error) throw error;
  };

  /** Escucha con la cola en silencio: el micrófono no debe grabar la voz de Claude, ni sonar pasos mientras graba. */
  async function whileCapturing<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    // Desde ya: un agente en segundo plano que sigue lanzando comandos no debe retrasar la escucha.
    capturing = true;
    try {
      await queue?.idle(signal);
      throwQueueError();
      return await run();
    } finally {
      capturing = false;
      armed = false;
    }
  }

  /** Lo armado ya no vale (Claude va a hablar o el usuario escribió): se descarta y los pasos vuelven a sonar. */
  const forgetArmed = () => {
    listenAfterIdle = false;
    if (!armed) return;
    armed = false;
    capturing = false;
    options.listen.disarm?.();
  };

  async function exclusive<T>(signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T | Paused> {
    cancelIdleRelease();
    active++;
    try {
      return await exclusiveRun(signal, run);
    } finally {
      active--;
      releaseWhenIdle();
    }
  }

  async function exclusiveRun<T>(signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T | Paused> {
    const claim = await lock.acquire();
    if (claim.status === 'busy') {
      await options.listen.close?.();
      await releaseResources();
      return paused(claim.owner);
    }
    keepResources();
    // Tras liberarlos (inactividad, `end` u otro chat), STT y TTS cargan a la vez en lugar de uno tras otro.
    if (released) warmUpResources();

    const controller = new AbortController();
    const forward = () => controller.abort(signal?.reason);
    if (signal?.aborted) forward();
    else signal?.addEventListener('abort', forward, { once: true });

    let lost = false;
    let checking = false;
    const watcher = setInterval(() => {
      if (checking || lost) return;
      checking = true;
      lock
        .isMine()
        .then(
          (mine) => {
            if (mine) return;
            lost = true;
            controller.abort();
          },
          () => {
            // Un fallo puntual al leer la reserva no debe cortar la conversación.
          },
        )
        .finally(() => {
          checking = false;
        });
    }, checkIntervalMs);

    try {
      const result = await run(controller.signal);
      if (!lost) return result;
    } catch (error) {
      if (!lost) throw error;
    } finally {
      clearInterval(watcher);
      signal?.removeEventListener('abort', forward);
    }

    await options.listen.close?.();
    await releaseResources();
    return paused(await lock.owner());
  }

  return {
    async start({ takeover = false, input } = {}) {
      const result = await lock.acquire({ takeover });
      if (result.status === 'busy') return { status: 'busy', owner: info(result.owner) };
      conversing = true;
      // Antes de preparar los recursos: el modo decide si hace falta el STT.
      if (input) {
        textOnly = input === 'text';
        await setInputMode(input);
        // Al pasar de hablar a escribir, el STT deja de hacer falta.
        if (textOnly && inputWarm) {
          inputWarm = false;
          await Promise.allSettled(inputResources.map((resource) => resource.release?.()));
        }
      }
      keepResources();
      warmUpResources();
      releaseWhenIdle();
      const tookOver = result.previous ? { tookOverFrom: info(result.previous) } : {};
      // El usuario escribe: ni se pregunta por el micrófono ni se abre.
      if (textOnly) return { status: 'started', ...tookOver };
      const before = microphone?.chosen();
      const choice = await microphone?.begin().catch(() => undefined);
      // Si cambia el micrófono, lo que tenía abierto el anterior ya no vale.
      if (microphone && microphone.chosen() !== before) await options.listen.close?.();
      // El micrófono queda abierto toda la sesión: así la señal suena en cuanto Claude termina de hablar.
      // Con la pregunta pendiente no se abre: grabaría del que no es.
      if (micReady()) options.listen.open?.();
      return {
        status: 'started',
        ...tookOver,
        ...(choice ? { chooseMicrophone: choice } : {}),
      };
    },

    async end() {
      conversing = false;
      // La despedida suena entera, con un límite por si la cola se quedó con mucho por decir.
      if (queue) {
        const limit = AbortSignal.timeout(endDrainLimitMs);
        await queue.idle(limit);
        if (limit.aborted) queue.stop();
      }
      // La siguiente conversación empieza en voz salvo que vuelva a pedir texto.
      if (textOnly) {
        textOnly = false;
        await setInputMode('voice');
      }
      await options.listen.close?.();
      await lock.release();
      await releaseResourcesLater();
    },

    async dispose() {
      queue?.stop();
      await options.listen.close?.();
      await releaseResources();
    },

    setInputMode,

    drained: () => queue?.idle() ?? Promise.resolve(),

    listen: ({ typedInput, ...request } = {}) => interruptible(typedInput, request.signal, (signal) => capture(signal, (signal) => whileCapturing(signal, async () => {
      // Lo que oyó el micrófono no vale si entretanto otro chat usó la voz: sería su conversación.
      const mine = await lock.isMine().catch(() => true);
      if (!mine) await options.listen.close?.();
      return exclusive(signal, async (signal) => {
        throwIfAborted(signal);
        const pending = microphone?.pending();
        if (pending) return choose(pending);
        return orChooseMicrophone(() => options.listen({ ...request, signal }));
      });
    }))),

    speak: async ({ listenAfter = true, wait = false, ...request }) => {
      // Antes de esperar a nada: si la respuesta anterior termina mientras tanto, no debe armar el micrófono.
      listenAfterIdle = false;
      armed = false;
      capturing = false;
      // Lo armado grabaría la propia voz de Claude. El micrófono sigue abierto, descartando lo que oye.
      options.listen.disarm?.();
      if (queue) {
        throwQueueError();
        if (splitSentences(request.text).length === 0) throw new VoiceError('INVALID_INPUT', 'No hay texto que decir.');
        const queued = await exclusive(request.signal, async (): Promise<Spoken> => {
          if (micReady()) options.listen.open?.();
          listenAfterIdle = listenAfter;
          queue.say(request.text);
          return { status: 'ok' };
        });
        if (queued.status !== 'ok' || !wait) return queued;
        await queue.idle(request.signal);
        if (request.signal?.aborted) queue.stop();
        return queued;
      }
      const result = await exclusive(request.signal, async (signal): Promise<Spoken> => {
        if (micReady()) options.listen.open?.();
        await options.speak({ ...request, signal });
        return { status: 'ok' };
      });
      // El usuario oye la señal en cuanto Claude calla, sin esperar a que el modelo pida `listen`.
      if (result.status === 'ok' && listenAfter && micReady()) options.listen.arm?.();
      return result;
    },

    ask: ({ typedInput, ...request }) => interruptible(typedInput, request.signal, (signal) => capture(signal, (signal) => {
      listenAfterIdle = false;
      options.listen.disarm?.();
      // La pregunta se lee en bloque, después de lo que quede en la cola.
      return whileCapturing(signal, () => exclusive(signal, async (signal) => {
        throwIfAborted(signal);
        // Si la cola armó el micrófono al vaciarse, grabaría la pregunta: se descarta antes de leerla.
        if (queue) options.listen.disarm?.();
        // Sin micrófono elegido, la pregunta se leería en voz alta sin poder oír la respuesta.
        const pending = microphone?.pending();
        if (pending) return choose(pending);
        options.listen.open?.();
        return orChooseMicrophone(() => options.ask({ ...request, signal }));
      }));
    })),

    step(text) {
      if (conversing && !capturing) queue?.step(text);
    },

    interrupt() {
      forgetArmed();
      queue?.interrupt();
    },

    async selectMicrophone(name) {
      if (!microphone) throw new VoiceError('CONFIG_INVALID', 'Este servidor no permite elegir el micrófono.');
      const before = microphone.chosen();
      const result = await microphone.select(name);
      if (result.status === 'ok' && result.microphone !== before) {
        // El micrófono abierto es el anterior: se cierra para que la siguiente escucha abra el elegido.
        await options.listen.close?.();
        if (micReady() && (await lock.isMine().catch(() => false))) options.listen.open?.();
      }
      return result;
    },
  };
}

function isPaused(value: unknown): value is Paused {
  return typeof value === 'object' && value !== null && (value as { status?: unknown }).status === 'paused';
}
