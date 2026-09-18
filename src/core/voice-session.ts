import type { Ask, AskRequest, AskResult } from './ask.js';
import type { Listen, ListenRequest, ListenResult } from './listen.js';
import type { LockOwner, SessionLock, VoiceResource } from './ports.js';
import type { Speak, SpeakRequest } from './speak.js';

export const DEFAULT_LOCK_CHECK_MS = 300;
export const DEFAULT_IDLE_CHECK_MS = 2_000;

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
  | { readonly status: 'started'; readonly tookOverFrom?: OwnerInfo }
  | { readonly status: 'busy'; readonly owner: OwnerInfo };

export interface Spoken {
  readonly status: 'ok';
}

export interface SessionSpeakRequest extends SpeakRequest {
  /**
   * Al terminar de hablar, abre el micrófono y hace sonar la señal sin esperar a `listen` (por defecto, sí).
   * `false` cuando no se espera respuesta: una despedida o un aviso de que Claude sigue trabajando.
   */
  readonly listenAfter?: boolean;
}

export interface VoiceSession {
  start(options?: { readonly takeover?: boolean }): Promise<StartResult>;
  end(): Promise<void>;
  listen(request?: ListenRequest): Promise<ListenResult | Paused>;
  speak(request: SessionSpeakRequest): Promise<Spoken | Paused>;
  ask(request: AskRequest): Promise<AskResult | Paused>;
}

export interface VoiceSessionOptions {
  readonly lock: SessionLock;
  readonly listen: Listen;
  readonly speak: Speak;
  readonly ask: Ask;
  /** Recursos de los proveedores que solo viven mientras este chat tiene la voz (p. ej. el modelo de Whisper). */
  readonly resources?: readonly VoiceResource[];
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
  readonly now?: () => number;
}

/**
 * Caso de uso: solo un chat usa la voz a la vez.
 * Cada operación reserva la voz (si está libre) y se corta en cuanto otro chat se la quita.
 */
export function createVoiceSession(options: VoiceSessionOptions): VoiceSession {
  const checkIntervalMs = options.checkIntervalMs ?? DEFAULT_LOCK_CHECK_MS;
  const releaseDelayMs = options.releaseDelayMs ?? 0;
  const idleCheckIntervalMs = options.idleCheckIntervalMs ?? DEFAULT_IDLE_CHECK_MS;
  const idleReleaseMs = options.idleReleaseMs ?? 0;
  const now = options.now ?? Date.now;
  const { lock } = options;
  const resources = options.resources ?? [];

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
  const warmUpResources = () => {
    released = false;
    for (const resource of resources) resource.warmUp?.().catch(() => {});
  };
  const releaseResources = async () => {
    keepResources();
    cancelIdleRelease();
    released = true;
    await Promise.allSettled(resources.map((resource) => resource.release?.()));
  };

  /** Si la conversación se abandona sin `end`, el modelo no se queda en memoria mientras el chat siga abierto. */
  const releaseWhenIdle = () => {
    cancelIdleRelease();
    if (idleReleaseMs <= 0 || resources.length === 0 || active > 0) return;
    idleTimer = setTimeout(() => void releaseResources(), idleReleaseMs);
  };

  /** Tras `end`: mantiene los recursos durante el margen por si la voz se retoma aquí, salvo que otro chat la tome. */
  const releaseResourcesLater = async () => {
    cancelIdleRelease();
    if (releaseDelayMs <= 0 || resources.length === 0) return releaseResources();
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
    async start({ takeover = false } = {}) {
      const result = await lock.acquire({ takeover });
      if (result.status === 'busy') return { status: 'busy', owner: info(result.owner) };
      keepResources();
      warmUpResources();
      releaseWhenIdle();
      // El micrófono queda abierto toda la sesión: así la señal suena en cuanto Claude termina de hablar.
      options.listen.open?.();
      return result.previous ? { status: 'started', tookOverFrom: info(result.previous) } : { status: 'started' };
    },

    async end() {
      await options.listen.close?.();
      await lock.release();
      await releaseResourcesLater();
    },

    listen: async (request = {}) => {
      // Lo que oyó el micrófono no vale si entretanto otro chat usó la voz: sería su conversación.
      const mine = await lock.isMine().catch(() => true);
      if (!mine) await options.listen.close?.();
      return exclusive(request.signal, (signal) => options.listen({ ...request, signal }));
    },

    speak: async ({ listenAfter = true, ...request }) => {
      // Lo armado grabaría la propia voz de Claude. El micrófono sigue abierto, descartando lo que oye.
      options.listen.disarm?.();
      const result = await exclusive(request.signal, async (signal): Promise<Spoken> => {
        options.listen.open?.();
        await options.speak({ ...request, signal });
        return { status: 'ok' };
      });
      // El usuario oye la señal en cuanto Claude calla, sin esperar a que el modelo pida `listen`.
      if (result.status === 'ok' && listenAfter) options.listen.arm?.();
      return result;
    },

    ask: (request) => {
      options.listen.disarm?.();
      return exclusive(request.signal, (signal) => {
        options.listen.open?.();
        return options.ask({ ...request, signal });
      });
    },
  };
}
