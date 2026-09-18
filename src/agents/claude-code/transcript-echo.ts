/** Herramientas cuya respuesta trae lo que dijo el usuario en `text`. */
const TRANSCRIPT_TOOLS = new Set(['listen', 'ask']);
const TRANSCRIPT_STATUSES = new Set(['ok', 'exit', 'selected', 'unclear']);

export interface HookOutput {
  readonly systemMessage: string;
}

/**
 * Adaptador de Claude Code: traduce un hook PostToolUse en el mensaje que la terminal muestra al usuario
 * con lo que dijo. Devuelve null si la llamada no trae transcripción.
 */
export function echoTranscript(hookInput: unknown): HookOutput | null {
  if (!isRecord(hookInput) || typeof hookInput.tool_name !== 'string') return null;
  const toolName = hookInput.tool_name.split('__').at(-1) ?? '';
  if (!TRANSCRIPT_TOOLS.has(toolName)) return null;

  const result = parseResult(textOf(hookInput.tool_response));
  if (!result || !TRANSCRIPT_STATUSES.has(String(result.status))) return null;

  const text = typeof result.text === 'string' ? result.text.trim() : '';
  return text ? { systemMessage: `Tú: ${text}` } : null;
}

/** La respuesta de una tool MCP puede llegar como texto, lista de bloques o `{ content: [...] }`. */
function textOf(response: unknown): string | null {
  if (typeof response === 'string') return response;
  const blocks = Array.isArray(response) ? response : isRecord(response) ? response.content : null;
  if (!Array.isArray(blocks)) return null;
  const texts = blocks.flatMap((block) => (isRecord(block) && typeof block.text === 'string' ? [block.text] : []));
  return texts.length > 0 ? texts.join('') : null;
}

function parseResult(text: string | null): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
