import type { ChoiceOption } from './choice-prompt.js';
import { normalize } from './transcript-policy.js';

/**
 * Empareja una respuesta hablada con las opciones de una pregunta.
 * Es deliberadamente conservador: ante la duda devuelve `unclear` y decide Claude.
 */

export type ChoiceMatch =
  | { readonly kind: 'selected'; readonly index: number }
  | { readonly kind: 'repeat' }
  | { readonly kind: 'unclear' };

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  '1': 1, uno: 1, primera: 1, primero: 1,
  '2': 2, dos: 2, segunda: 2, segundo: 2,
  '3': 3, tres: 3, tercera: 3, tercero: 3,
  '4': 4, cuatro: 4, cuarta: 4, cuarto: 4,
};
const LAST_WORDS = new Set(['ultima', 'ultimo']);
/** Palabras que convierten un número suelto en una referencia a opción: "la dos", "opción tres". */
const NUMBER_MARKERS = new Set(['la', 'el', 'opcion', 'numero']);
/** En respuestas así de cortas un número siempre es una elección ("uno", "la dos", "opción tres"). */
const SHORT_ANSWER_TOKENS = 3;

const REPEAT = /\b(repite\w*|repeti\w*|otra vez|de nuevo|no te (oi|escuche|entendi)|como dices|que dijiste|mande)\b/;
const MAX_REPEAT_TOKENS = 6;
const UNCERTAIN = /\b(ninguna|ninguno|otra cosa|otra opcion|no se|no estoy seguro|depende|ambas|ambos|las dos|los dos|todas|todos)\b/;

const STOP_WORDS = new Set([
  'la', 'el', 'los', 'las', 'lo', 'de', 'del', 'al', 'con', 'y', 'o', 'a', 'en', 'un', 'una',
  'por', 'para', 'que', 'mi', 'me', 'se', 'su', 'es', 'opcion',
]);

export function matchChoice(answer: string, options: readonly ChoiceOption[]): ChoiceMatch {
  const normalized = normalize(answer);
  const tokens = normalized.split(' ').filter(Boolean);
  if (tokens.length === 0) return { kind: 'unclear' };
  if (tokens.length <= MAX_REPEAT_TOKENS && REPEAT.test(normalized)) return { kind: 'repeat' };

  const labels = options.map((option) => normalize(option.label).split(' ').filter(Boolean));

  const fullLabelMatches = labels.flatMap((label, i) => (label.length > 0 && containsSequence(tokens, label) ? [i] : []));
  const uncertaintyIsTheAnswer = fullLabelMatches.some((i) => UNCERTAIN.test(labels[i]!.join(' ')));
  if (UNCERTAIN.test(normalized) && !uncertaintyIsTheAnswer) return { kind: 'unclear' };

  const candidates = new Set([
    ...fullLabelMatches,
    ...numberReferences(tokens, options.length),
    ...distinctiveWordMatches(tokens, labels),
  ]);
  if (candidates.size !== 1) return { kind: 'unclear' };

  const [index] = candidates as Set<number>;
  return index! >= 0 && index! < options.length ? { kind: 'selected', index: index! } : { kind: 'unclear' };
}

/** Índices (base 0) referidos por número u ordinal. Un número fuera de rango se conserva para forzar `unclear`. */
function numberReferences(tokens: readonly string[], optionCount: number): number[] {
  const indices: number[] = [];
  tokens.forEach((token, i) => {
    const number = LAST_WORDS.has(token) ? optionCount : NUMBER_WORDS[token];
    if (number === undefined) return;
    const isReference = tokens.length <= SHORT_ANSWER_TOKENS || NUMBER_MARKERS.has(tokens[i - 1] ?? '');
    if (isReference) indices.push(number - 1);
  });
  return indices;
}

/**
 * Opciones nombradas por una palabra que solo aparece en su etiqueta ("la de ElevenLabs").
 * Compara también palabras juntas, porque el STT separa o une nombres propios a su antojo:
 * "Eleven Labs" ↔ "ElevenLabs".
 */
function distinctiveWordMatches(tokens: readonly string[], labels: readonly (readonly string[])[]): number[] {
  const significant = labels.map((label) => {
    const words = new Set(label.filter((t) => t.length >= 3 && !STOP_WORDS.has(t)));
    const compact = label.join('');
    if (label.length > 1 && compact.length >= MIN_COMPOUND_LENGTH) words.add(compact);
    return words;
  });
  const occurrences = new Map<string, number>();
  for (const words of significant) for (const word of words) occurrences.set(word, (occurrences.get(word) ?? 0) + 1);

  const answer = new Set(withCompounds(tokens));
  return significant.flatMap((words, i) =>
    [...words].some((word) => occurrences.get(word) === 1 && answer.has(word)) ? [i] : [],
  );
}

const MIN_COMPOUND_LENGTH = 5;
const MAX_COMPOUND_WORDS = 3;

/** Las palabras más sus uniones con las siguientes: ["eleven", "labs"] → [..., "elevenlabs"]. */
function withCompounds(tokens: readonly string[]): string[] {
  const out = [...tokens];
  for (let size = 2; size <= MAX_COMPOUND_WORDS; size++) {
    for (let start = 0; start + size <= tokens.length; start++) {
      const compound = tokens.slice(start, start + size).join('');
      if (compound.length >= MIN_COMPOUND_LENGTH) out.push(compound);
    }
  }
  return out;
}

function containsSequence(haystack: readonly string[], needle: readonly string[]): boolean {
  for (let start = 0; start + needle.length <= haystack.length; start++) {
    if (needle.every((word, j) => haystack[start + j] === word)) return true;
  }
  return false;
}
