import type { MicrophoneChoice } from './microphone.js';
import type { InputMode, VoiceSession } from './voice-session.js';

/** El host conserva su editor y el envío de mensajes; este controlador solo coordina la voz. */
export interface NativeInputState {
  readonly available: boolean;
  readonly draft: boolean;
  readonly busy: boolean;
}

export type NativeVoice = Pick<VoiceSession, 'listen' | 'speak' | 'setInputMode' | 'end' | 'selectMicrophone'> & {
  close(): Promise<void>;
};

export interface NativeConversation {
  update(state: NativeInputState): void;
  submitted(): void;
  turnEnded(spokenText?: string): void;
  stop(): Promise<void>;
  readonly finished: Promise<void>;
}

export interface NativeConversationOptions {
  readonly voice: NativeVoice;
  readonly sendText: (text: string) => Promise<void>;
  readonly onError: (error: unknown) => void;
  readonly onPaused: () => void;
  /**
   * Pregunta al usuario qué micrófono usar (hay varios, o el elegido se desconectó). Resuelve con el nombre elegido,
   * o sin él si no quiso elegir: entonces la conversación termina. Se cancela con `signal` al detenerla.
   */
  readonly chooseMicrophone?: (choice: MicrophoneChoice, signal: AbortSignal) => Promise<string | undefined>;
  readonly greeting?: string;
}

export const NO_MICROPHONE_MESSAGE = 'No hay ningún micrófono conectado.';

/** Una única operación de audio a la vez. Un borrador invalida hasta las transcripciones que llegan tarde. */
export function createNativeConversation(options: NativeConversationOptions): NativeConversation {
  const { voice } = options;
  let state: NativeInputState = { available: false, draft: false, busy: false };
  let active = true;
  let awaitingReply = false;
  let revision = 0;
  let notification = 0;
  let wake: (() => void) | undefined;
  let operation: { kind: 'listen' | 'speak' | 'choose'; controller: AbortController } | undefined;
  let mode: InputMode | undefined;
  const replies = options.greeting ? [options.greeting] : [];

  const notify = () => {
    notification++;
    wake?.();
    wake = undefined;
  };
  const canListen = () => active && state.available && !state.draft && !state.busy && !awaitingReply;
  const cancelCapture = () => {
    revision++;
    if (operation?.kind === 'listen') operation.controller.abort();
  };
  const setMode = async (next: InputMode) => {
    if (mode === next) return;
    await voice.setInputMode(next);
    mode = next;
  };

  /** Elige micrófono hasta que el servidor lo acepte. Sin elección, la conversación no puede seguir escuchando. */
  async function pickMicrophone(choice: MicrophoneChoice): Promise<boolean> {
    let current = choice;
    for (;;) {
      if (current.available.length === 0) throw new Error(NO_MICROPHONE_MESSAGE);
      let name: string | undefined;
      if (current.available.length === 1) {
        name = current.available[0];
      } else {
        if (!options.chooseMicrophone) return false;
        const controller = new AbortController();
        operation = { kind: 'choose', controller };
        try {
          name = await options.chooseMicrophone(current, controller.signal);
        } finally {
          operation = undefined;
        }
      }
      if (!name || !active) return false;
      const result = await voice.selectMicrophone(name);
      if (result.status === 'ok') return true;
      current = { available: result.available };
    }
  }

  async function run(): Promise<void> {
    try {
      while (active) {
        const notified = notification;
        if (replies.length > 0) {
          await setMode('text');
          if (!active) break;
          const controller = new AbortController();
          operation = { kind: 'speak', controller };
          // `wait`: aquí no hay modelo que siga trabajando; abortar la operación debe callar la voz.
          const result = await voice.speak({ text: replies.shift()!, listenAfter: false, wait: true, signal: controller.signal });
          operation = undefined;
          if (result.status === 'paused') {
            options.onPaused();
            break;
          }
          continue;
        }
        if (!canListen()) {
          await setMode('text');
          if (!active) break;
          if (notified !== notification) continue;
          await new Promise<void>((resolve) => { wake = resolve; });
          continue;
        }

        await setMode('voice');
        if (!canListen()) continue;
        const captured = revision;
        const controller = new AbortController();
        operation = { kind: 'listen', controller };
        let result: Awaited<ReturnType<NativeVoice['listen']>>;
        try {
          result = await voice.listen({ signal: controller.signal });
        } catch (error) {
          if (controller.signal.aborted) continue;
          throw error;
        } finally {
          operation = undefined;
        }
        if (!canListen() || captured !== revision) continue;
        if (result.status === 'paused') {
          options.onPaused();
          break;
        }
        if (result.status === 'choose_microphone') {
          await setMode('text');
          if (!active || !await pickMicrophone(result)) break;
          continue;
        }
        if (result.status === 'exit') {
          await setMode('text');
          if (!active) break;
          const controller = new AbortController();
          operation = { kind: 'speak', controller };
          await voice.speak({ text: 'Aquí estaré cuando me necesite.', listenAfter: false, wait: true, signal: controller.signal });
          operation = undefined;
          break;
        }
        if (result.status !== 'ok') continue;

        awaitingReply = true;
        await setMode('text');
        // También se comprueba después del cierre asíncrono del micrófono.
        if (!active || !state.available || state.draft || state.busy || captured !== revision) {
          awaitingReply = false;
          continue;
        }
        await options.sendText(result.text);
      }
    } catch (error) {
      if (active) options.onError(error);
    } finally {
      active = false;
      operation?.controller.abort();
      try {
        await voice.setInputMode('text');
        await voice.end();
      } catch (error) {
        options.onError(error);
      } finally {
        await voice.close().catch(options.onError);
      }
    }
  }

  // Arranca en microtask para que el host pueda conectar primero el estado del editor.
  const finished = Promise.resolve().then(run);
  return {
    finished,
    update(next) {
      if (state.available === next.available && state.draft === next.draft && state.busy === next.busy) return;
      state = next;
      if (!canListen()) cancelCapture();
      notify();
    },
    submitted() {
      awaitingReply = true;
      cancelCapture();
      notify();
    },
    turnEnded(text) {
      awaitingReply = false;
      if (text?.trim()) replies.push(text);
      cancelCapture();
      notify();
    },
    stop() {
      active = false;
      operation?.controller.abort();
      notify();
      return finished;
    },
  };
}
