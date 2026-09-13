import { matchChoice } from './choice-matcher.js';
import {
  MAX_CHOICE_OPTIONS,
  MIN_CHOICE_OPTIONS,
  formatChoicePrompt,
  type ChoiceQuestion,
} from './choice-prompt.js';
import { VoiceError } from './errors.js';
import type { Listen } from './listen.js';
import type { CallOptions } from './ports.js';
import type { Speak } from './speak.js';

export const DEFAULT_MAX_REPEATS = 2;
export const DEFAULT_SILENT_RETRIES = 1;

export interface AskOptions {
  readonly speak: Speak;
  readonly listen: Listen;
  /** Veces que se relee la pregunta si el usuario pide "repite". */
  readonly maxRepeats?: number;
  /** Escuchas extra si nadie contesta. */
  readonly silentRetries?: number;
}

export interface AskRequest extends ChoiceQuestion, CallOptions {
  readonly maxSeconds?: number;
}

export type AskResult =
  | { readonly status: 'selected'; readonly option: number; readonly label: string; readonly text: string }
  | { readonly status: 'unclear'; readonly text: string }
  | { readonly status: 'no_answer' }
  | { readonly status: 'exit'; readonly text: string };

export type Ask = (request: AskRequest) => Promise<AskResult>;

/**
 * Caso de uso: hacer una pregunta con opciones en voz alta y escuchar la elección.
 * Compone `speak` y `listen`, así que funciona con cualquier proveedor STT/TTS.
 */
export function createAsk(options: AskOptions): Ask {
  const maxRepeats = options.maxRepeats ?? DEFAULT_MAX_REPEATS;
  const silentRetries = options.silentRetries ?? DEFAULT_SILENT_RETRIES;

  return async (request) => {
    validate(request);
    const { signal, maxSeconds } = request;
    const prompt = formatChoicePrompt(request);

    await options.speak({ text: prompt, signal });

    let repeats = 0;
    let silences = 0;
    for (;;) {
      const heard = await options.listen({ signal, maxSeconds });

      if (heard.status === 'no_speech') {
        if (silences++ < silentRetries) continue;
        return { status: 'no_answer' };
      }

      const match = matchChoice(heard.text, request.options);
      if (match.kind === 'selected') {
        return {
          status: 'selected',
          option: match.index + 1,
          label: request.options[match.index]!.label,
          text: heard.text,
        };
      }
      // Una opción llamada "Termina" gana a la frase de salida; si no, se respeta la salida.
      if (heard.status === 'exit') return { status: 'exit', text: heard.text };

      if (match.kind === 'repeat' && repeats++ < maxRepeats) {
        await options.speak({ text: prompt, signal });
        continue;
      }
      return { status: 'unclear', text: heard.text };
    }
  };
}

function validate({ question, options, recommended }: ChoiceQuestion): void {
  if (question.trim() === '') throw new VoiceError('INVALID_INPUT', 'La pregunta está vacía.');
  if (options.length < MIN_CHOICE_OPTIONS || options.length > MAX_CHOICE_OPTIONS) {
    throw new VoiceError(
      'INVALID_INPUT',
      `Una pregunta hablada necesita entre ${MIN_CHOICE_OPTIONS} y ${MAX_CHOICE_OPTIONS} opciones; recibió ${options.length}.`,
    );
  }
  if (options.some((option) => option.label.trim() === '')) {
    throw new VoiceError('INVALID_INPUT', 'Todas las opciones necesitan un nombre.');
  }
  if (recommended !== undefined && (!Number.isInteger(recommended) || recommended < 1 || recommended > options.length)) {
    throw new VoiceError('INVALID_INPUT', `La opción recomendada debe estar entre 1 y ${options.length}.`);
  }
}
