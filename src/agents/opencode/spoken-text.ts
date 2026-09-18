/** Versión hablada conservadora: el texto completo permanece en el chat nativo. */
export function spokenText(markdown: string, maxChars = 800): string {
  const text = markdown
    .replace(/```[\s\S]*?(?:```|$)/g, ' El código está en el chat. ')
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, ' El código está en el chat. ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/`[^`]*`/g, ' ')
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/gm, '')
    .replace(/[*_~]/g, '')
    .replace(/\s+/g, ' ').trim();
  if (text.length <= maxChars) return text;
  const suffix = ' El resto está en el chat.';
  const cut = text.slice(0, maxChars - suffix.length);
  const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  const boundary = sentence >= cut.length / 2 ? sentence + 1 : Math.max(0, cut.lastIndexOf(' '));
  return cut.slice(0, boundary || cut.length).trimEnd() + suffix;
}
