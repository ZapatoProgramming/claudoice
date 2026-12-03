/** Por debajo de esta longitud, una línea se une a la vecina: el TTS suena raro con textos mínimos. */
export const MIN_IDEA_CHARS = 12;

/** Algo que decir: una letra o un dígito. Lo demás ("...") no se sintetiza. */
const SPEAKABLE = /[\p{L}\p{N}]/u;

/**
 * Parte el texto en ideas para sintetizarlas una a una: mientras suena una, se genera la siguiente. Cada línea es una
 * idea; las frases de una misma línea se generan juntas, así suenan seguidas y con su entonación, sin pausas entre
 * ellas. Una línea corta se une a la siguiente (la última, a la anterior).
 */
export function splitIdeas(text: string): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => SPEAKABLE.test(line));
  return mergeShort(lines);
}

function mergeShort(lines: readonly string[]): string[] {
  const merged: string[] = [];
  let carry = '';
  lines.forEach((line, index) => {
    const idea = carry ? `${carry} ${line}` : line;
    carry = '';
    const short = idea.length < MIN_IDEA_CHARS;
    if (short && index < lines.length - 1) {
      carry = idea;
    } else if (short && merged.length > 0) {
      merged[merged.length - 1] = `${merged.at(-1)} ${idea}`;
    } else {
      merged.push(idea);
    }
  });
  return merged;
}
