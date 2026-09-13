/**
 * Decide qué significa una transcripción cruda: nada útil, una orden de salida o un mensaje.
 * Es independiente del proveedor STT, así que cualquier adaptador nuevo la hereda.
 */

export type TranscriptVerdict =
  | { readonly status: 'no_speech' }
  | { readonly status: 'exit'; readonly text: string }
  | { readonly status: 'ok'; readonly text: string };

export type TranscriptPolicy = (rawText: string) => TranscriptVerdict;

export interface TranscriptPolicyOptions {
  /** Frases que, dichas solas, cierran la conversación. Se comparan sin tildes ni puntuación. */
  readonly exitPhrases?: readonly string[];
  /** Muletillas que se ignoran al buscar una frase de salida ("ok, adiós" → "adiós"). */
  readonly fillerWords?: readonly string[];
  /** Textos que los modelos STT inventan sobre audio casi mudo. */
  readonly hallucinations?: readonly RegExp[];
}

export const DEFAULT_EXIT_PHRASES: readonly string[] = [
  'salir',
  'adios',
  'hasta luego',
  'chao',
  'chau',
  'termina',
  'terminar',
  'terminamos',
  'fin',
  'para ya',
  'detente',
  'exit',
  'quit',
  'bye',
  'goodbye',
];

export const DEFAULT_FILLER_WORDS: readonly string[] = [
  'ok',
  'okay',
  'vale',
  'bueno',
  'bien',
  'pues',
  'eh',
  'oye',
  'claude',
  'gracias',
  'por',
  'favor',
];

export const DEFAULT_HALLUCINATIONS: readonly RegExp[] = [
  /amara\.org/i,
  /^subt[ií]tulos?\b.*\bpor\b/i,
  /^subtitulad[oa]s? por\b/i,
  /iglesia de jesucristo de los santos de los [uú]ltimos d[ií]as/i,
  /^gracias por ver(nos| el v[ií]deo)?[.!¡]*$/i,
  /^(suscr[ií]bete|dale like)\b/i,
  /^thanks? (you )?for watching[.!]*$/i,
];

/** Etiquetas de sonido que añade Whisper: [Música], (risas), *aplausos*. */
const SOUND_TAGS = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g;

export function createTranscriptPolicy(options: TranscriptPolicyOptions = {}): TranscriptPolicy {
  const exitPhrases = new Set((options.exitPhrases ?? DEFAULT_EXIT_PHRASES).map(normalize));
  const fillers = new Set((options.fillerWords ?? DEFAULT_FILLER_WORDS).map(normalize));
  const hallucinations = options.hallucinations ?? DEFAULT_HALLUCINATIONS;

  return (rawText) => {
    const text = rawText.replace(SOUND_TAGS, ' ').replace(/\s+/g, ' ').trim();
    const normalized = normalize(text);
    // Sin ¡/¿ iniciales, para que los patrones anclados con ^ también cubran "¡Suscríbete…!".
    const unopened = text.replace(/^[¡¿]+\s*/, '');
    if (normalized === '' || hallucinations.some((pattern) => pattern.test(unopened))) {
      return { status: 'no_speech' };
    }

    const withoutFillers = normalized
      .split(' ')
      .filter((word) => !fillers.has(word))
      .join(' ');
    if (exitPhrases.has(normalized) || exitPhrases.has(withoutFillers)) {
      return { status: 'exit', text };
    }

    return { status: 'ok', text };
  };
}

/** Minúsculas, sin tildes ni puntuación, espacios colapsados. */
export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
