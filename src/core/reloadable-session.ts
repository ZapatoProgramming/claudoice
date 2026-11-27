import type { DisposableVoiceSession, InputMode, VoiceSession } from './voice-session.js';

export interface ReloadableSessionOptions {
  /** Compone la sesión con la configuración actual. Lanza si esa configuración no es válida. */
  readonly build: () => DisposableVoiceSession;
  /** Si la configuración cambió desde la última consulta (p. ej., se editó el .env). */
  readonly changed: () => boolean;
  /** Recibe el error cuando la sesión no se puede componer, p. ej. para registrarlo. */
  readonly onBuildError?: (error: unknown) => void;
}

/**
 * Sesión de voz que se recompone en `start` cuando cambia la configuración: lo que escribe /claudoice:setup vale en la
 * siguiente conversación sin reiniciar el servidor. Nunca se recompone con una operación en curso; entonces espera al
 * siguiente `start`. Si la configuración no es válida, el servidor arranca igualmente y cada operación devuelve el
 * error hasta que se corrija.
 */
export function createReloadableSession(options: ReloadableSessionOptions): VoiceSession {
  let current: DisposableVoiceSession | undefined;
  let failure: unknown;
  /** La sesión no refleja la configuración actual: falta recomponerla. */
  let stale = true;
  let inFlight = 0;
  /** Lo eligió el host para esta conexión: sobrevive a la sesión que lo recibió. */
  let inputMode: InputMode = 'voice';
  /** Lo que tarda en soltarse la sesión anterior. Hasta entonces no empieza otra: no habría dos modelos cargados. */
  let disposing: Promise<void> = Promise.resolve();

  /** Síncrono: dos `start` seguidos no pueden componer dos sesiones. Devuelve la que se sustituye. */
  const rebuild = (): DisposableVoiceSession | undefined => {
    try {
      const next = options.build();
      const previous = current;
      current = next;
      failure = undefined;
      stale = false;
      return previous;
    } catch (error) {
      failure = error;
      options.onBuildError?.(error);
      throw error;
    }
  };

  try {
    rebuild();
  } catch {
    // `start` vuelve a intentarlo y devuelve el error.
  }

  const run = async <T>(operation: (session: DisposableVoiceSession) => Promise<T>): Promise<T> => {
    inFlight++;
    try {
      if (!current) throw failure;
      return await operation(current);
    } finally {
      inFlight--;
    }
  };

  return {
    async start(startOptions) {
      // Sin esperas hasta asignar `disposing`: un segundo `start` simultáneo ve la sesión nueva y espera lo mismo.
      if (options.changed()) stale = true;
      if (stale && inFlight === 0) {
        const previous = rebuild();
        disposing = previous ? previous.dispose().catch(() => {}) : Promise.resolve();
        if (inputMode === 'text') await current?.setInputMode('text');
      }
      await disposing;
      return run((session) => session.start(startOptions));
    },

    // Sin sesión no hay nada que terminar: tras un `start` fallido, `end` no repite el error.
    end: async () => {
      if (current) await run((session) => session.end());
    },

    async setInputMode(mode) {
      inputMode = mode;
      if (current) await run((session) => session.setInputMode(mode));
    },

    listen: (request) => run((session) => session.listen(request)),
    speak: (request) => run((session) => session.speak(request)),
    ask: (request) => run((session) => session.ask(request)),
    // La elección vive fuera de la sesión (la comparten la anterior y la que la sustituye), así que no se pierde al recomponer.
    selectMicrophone: (name) => run((session) => session.selectMicrophone(name)),
  };
}
