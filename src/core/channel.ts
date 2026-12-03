/** Un paso más largo deja de ser un aviso breve: se recorta. */
export const MAX_STEP_CHARS = 150;

/**
 * Lo que un hook del host envía al servidor de voz de su sesión: un paso que contar en voz (lo que Claude está
 * haciendo) o que el usuario escribió y hay que callar. `session` identifica la conversación del host.
 */
export type ChannelMessage =
  | { readonly v: 1; readonly session: string; readonly type: 'step'; readonly text: string }
  | { readonly v: 1; readonly session: string; readonly type: 'interrupt' };

/** Una línea JSON del canal, validada. `null` si no es un mensaje válido. */
export function parseChannelMessage(line: string): ChannelMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { v, session, type, text } = value as Record<string, unknown>;
  if (v !== 1 || typeof session !== 'string' || session === '') return null;
  if (type === 'interrupt') return { v, session, type };
  if (type !== 'step' || typeof text !== 'string' || text.trim() === '') return null;
  return { v, session, type, text: text.trim().slice(0, MAX_STEP_CHARS) };
}
