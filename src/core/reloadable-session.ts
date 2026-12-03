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
  /** El modo que se pidió al empezar (`start({ input })`): la sesión nueva lo recibe en su propio `start`. Dura hasta `end`. */
  let startInput: InputMode | undefined;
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
      let rebuilt = false;
      if (stale && inFlight === 0) {
        rebuilt = true;
        const previous = rebuild();
        // Lo que la sesión anterior tenía en la cola termina de sonar antes de soltarla.
        disposing = previous ? previous.drained().then(() => previous.dispose()).catch(() => {}) : Promise.resolve();
        if (inputMode === 'text') await current?.setInputMode('text');
      }
      await disposing;
      // La sesión recompuesta no sabe que el usuario eligió escribir: se lo dice este mismo `start`.
      const inherited = rebuilt && startInput && !startOptions?.input ? { ...startOptions, input: startInput } : startOptions;
      const result = await run((session) => session.start(inherited));
      // Si otro chat tiene la voz, el modo no cambió.
      if (startOptions?.input && result.status === 'started') startInput = startOptions.input;
      return result;
    },

    // Sin sesión no hay nada que terminar: tras un `start` fallido, `end` no repite el error.
    end: async () => {
      startInput = undefined;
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
    // Llegan por el canal en cualquier momento: sin sesión, no hay nada que decir ni que callar.
    step: (text) => current?.step(text),
    interrupt: () => current?.interrupt(),
  };
}
