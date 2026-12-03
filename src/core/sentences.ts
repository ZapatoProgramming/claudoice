/** Por debajo de esta longitud, una frase (salvo la primera) se une a la vecina: el TTS suena raro con textos mínimos. */
export const MIN_SENTENCE_CHARS = 12;

/** Tras ellas el punto no cierra la frase. En minúsculas y sin el punto. */
const ABBREVIATIONS = new Set(['sr', 'sra', 'srta', 'dr', 'dra', 'ud', 'uds', 'etc', 'ej', 'aprox', 'núm', 'vs']);

/** Puntuación que cierra una frase cuando la sigue un espacio. */
const SENTENCE_END = /[.?!…]+(?=\s)/gu;

/** Algo que decir: una letra o un dígito. Lo demás ("...") no se sintetiza. */
const SPEAKABLE = /[\p{L}\p{N}]/u;

/**
 * Parte el texto en frases para sintetizarlas una a una: la primera suena mientras se genera la siguiente.
 * Corta tras `.`, `?`, `!` y `…` seguidos de espacio, y en los saltos de línea; nunca dentro de un número ni tras una
 * abreviatura. La primera frase va sola aunque sea corta: así la primera palabra llega antes.
 */
export function splitSentences(text: string): string[] {
  const fragments = text.split(/\r?\n/).flatMap(splitLine).filter((fragment) => SPEAKABLE.test(fragment));
  return mergeShort(fragments);
}

function splitLine(line: string): string[] {
  const fragments: string[] = [];
  let start = 0;
  for (const match of line.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length;
    if (match[0] === '.' && ABBREVIATIONS.has(lastWord(line.slice(start, match.index)))) continue;
    fragments.push(line.slice(start, end).trim());
    start = end;
  }
  fragments.push(line.slice(start).trim());
  return fragments.filter((fragment) => fragment !== '');
}

function lastWord(text: string): string {
  return (text.split(/\s+/).at(-1) ?? '').toLowerCase();
}

/** Une cada fragmento corto (salvo el primero) al siguiente o, si es el último, al anterior. */
function mergeShort(fragments: readonly string[]): string[] {
  const merged: string[] = [];
  let carry = '';
  fragments.forEach((fragment, index) => {
    const sentence = carry ? `${carry} ${fragment}` : fragment;
    carry = '';
    const short = index > 0 && sentence.length < MIN_SENTENCE_CHARS;
    if (short && index < fragments.length - 1) {
      carry = sentence;
    } else if (short && merged.length > 0) {
      merged[merged.length - 1] = `${merged.at(-1)} ${sentence}`;
    } else {
      merged.push(sentence);
    }
  });
  return merged;
}
