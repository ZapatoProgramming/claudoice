/** Pregunta con opciones cerradas, pensada para leerse en voz alta. */

export interface ChoiceOption {
  readonly label: string;
  readonly description?: string;
}

export interface ChoiceQuestion {
  readonly question: string;
  readonly options: readonly ChoiceOption[];
  /** Número de la opción recomendada, empezando en 1. */
  readonly recommended?: number;
}

export const MIN_CHOICE_OPTIONS = 2;
export const MAX_CHOICE_OPTIONS = 4;

const SPOKEN_NUMBERS = ['uno', 'dos', 'tres', 'cuatro'] as const;

/** "¿Qué usamos? Uno, Whisper: gratis. Dos, ElevenLabs: de pago. Te recomiendo la opción uno." */
export function formatChoicePrompt({ question, options, recommended }: ChoiceQuestion): string {
  const parts = [withEnding(question.trim(), '?')];

  options.forEach((option, i) => {
    const label = trimEnding(option.label);
    const description = option.description ? trimEnding(option.description) : '';
    parts.push(`${capitalize(SPOKEN_NUMBERS[i]!)}, ${label}${description ? `: ${description}` : ''}.`);
  });

  if (recommended !== undefined) parts.push(`Te recomiendo la opción ${SPOKEN_NUMBERS[recommended - 1]}.`);
  return parts.join(' ');
}

function withEnding(text: string, ending: string): string {
  return /[.?!…]$/.test(text) ? text : `${text}${ending}`;
}

function trimEnding(text: string): string {
  return text.trim().replace(/[.,;:]+$/, '');
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
