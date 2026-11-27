/** CLAUDOICE_MIC_DEVICE=ask: el usuario elige el micrófono al empezar cada conversación por voz. */
export const ASK_MIC_DEVICE = 'ask';

/** Lo que hay que preguntar al usuario: qué micrófonos hay conectados y, tras una desconexión, cuál se fue. */
export interface MicrophoneChoice {
  readonly available: readonly string[];
  /** El elegido la vez anterior, si sigue conectado: la opción recomendada. */
  readonly last?: string;
  /** El micrófono elegido que se desconectó. */
  readonly lost?: string;
}

export type SelectMicrophoneResult =
  | { readonly status: 'ok'; readonly microphone: string }
  | { readonly status: 'not_found'; readonly available: readonly string[] };

/** Qué micrófono escucha: lo que la sesión de voz necesita saber, sin conocer los dispositivos. */
export interface MicrophoneSelector {
  /**
   * Al empezar la voz: olvida la elección anterior y devuelve qué preguntar. Nada si la entrada está fijada en la
   * configuración o si solo hay un micrófono (entonces queda elegido).
   */
  begin(): Promise<MicrophoneChoice | undefined>;
  /** La pregunta sin responder. Mientras la haya no se escucha: se grabaría del micrófono equivocado. */
  pending(): MicrophoneChoice | undefined;
  /** El micrófono elegido en esta conversación, si se eligió uno. */
  chosen(): string | undefined;
  select(name: string): Promise<SelectMicrophoneResult>;
  /** Tras un fallo del micrófono: si el elegido ya no está conectado, qué preguntar. Nada si el fallo es otro. */
  lost(): Promise<MicrophoneChoice | undefined>;
}

export interface MicrophoneSelection extends MicrophoneSelector {
  /** `ask: false` cuando la configuración fija la entrada: no se pregunta al empezar. */
  configure(options: { readonly ask: boolean }): void;
}

/** Dónde se recuerda el último micrófono elegido, para recomendarlo aunque el servidor se haya reiniciado. */
export interface MicrophoneMemory {
  load(): string | undefined;
  save(name: string): void;
}

export interface MicrophoneSelectionOptions {
  /** Nombres de las entradas de audio conectadas ahora mismo. */
  readonly list: () => Promise<readonly string[]>;
  /** Sin ella, el último elegido solo se recuerda mientras viva este proceso. */
  readonly memory?: MicrophoneMemory;
}

/**
 * La elección se hace por nombre, no por índice: un dispositivo nuevo (uno virtual de Teams, unos auriculares)
 * desplaza los índices, y un nombre sigue señalando el mismo micrófono o deja claro que ya no está.
 */
export function createMicrophoneSelection(options: MicrophoneSelectionOptions): MicrophoneSelection {
  let ask = true;
  let chosen: string | undefined;
  // Cada chat de Claude Code lanza su propio servidor: sin la memoria, la primera pregunta nunca tendría recomendación.
  let last = options.memory?.load();
  let question: MicrophoneChoice | undefined;

  const find = (available: readonly string[], name: string) => {
    const wanted = name.trim().toLocaleLowerCase();
    return available.find((candidate) => candidate === name) ??
      available.find((candidate) => candidate.toLocaleLowerCase() === wanted);
  };

  return {
    configure(next) {
      ask = next.ask;
    },

    async begin() {
      last = chosen ?? last;
      chosen = undefined;
      question = undefined;
      if (!ask) return undefined;

      const available = await options.list();
      // Sin entradas que listar no hay qué preguntar: al escuchar, el error del micrófono dice qué pasa.
      if (available.length === 0) return undefined;
      if (available.length === 1) {
        chosen = available[0];
        return undefined;
      }
      question = last && available.includes(last) ? { available, last } : { available };
      return question;
    },

    pending: () => question,
    chosen: () => chosen,

    async select(name) {
      const available = await options.list();
      const match = find(available, name);
      if (!match) {
        // La siguiente pregunta ofrece lo que hay ahora, no lo que había cuando se hizo la anterior.
        if (question) question = { ...question, available };
        return { status: 'not_found', available };
      }
      chosen = match;
      last = match;
      options.memory?.save(match);
      question = undefined;
      return { status: 'ok', microphone: match };
    },

    async lost() {
      if (!chosen) return undefined;
      const available = await options.list();
      if (available.includes(chosen)) return undefined;
      const gone = chosen;
      last = gone;
      chosen = undefined;
      question = { available, lost: gone };
      return question;
    },
  };
}
