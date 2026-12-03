/** Herramientas que escuchan al usuario: lo que escriba mientras tanto debe cortarlas. */
const LISTENING_TOOLS = new Set(['listen', 'ask']);

/** Argumento que solo rellena este hook; el servidor MCP lo usa para vigilar lo que el usuario escribe. */
export const TRANSCRIPT_PATH_ARG = 'transcriptPath';

/** Argumento de `start_voice` que solo rellena este hook: el servidor acepta del canal solo los mensajes de su sesión. */
export const SESSION_ID_ARG = 'sessionId';

export interface PreToolUseOutput {
  readonly hookSpecificOutput: {
    readonly hookEventName: 'PreToolUse';
    readonly updatedInput: Record<string, unknown>;
  };
}

/**
 * Adaptador de Claude Code: añade la ruta del transcript a `listen` y `ask`, y el id de la sesión a `start_voice`,
 * desde el hook PreToolUse.
 * `updatedInput` sustituye la entrada entera, así que conserva los argumentos del modelo.
 * Devuelve null si la llamada no escucha o el hook no trae la ruta.
 */
export function withTranscriptPath(hookInput: unknown): PreToolUseOutput | null {
  if (!isRecord(hookInput) || typeof hookInput.tool_name !== 'string') return null;
  const toolName = hookInput.tool_name.split('__').at(-1) ?? '';
  const toolInput = isRecord(hookInput.tool_input) ? hookInput.tool_input : {};
  if (toolName === 'start_voice') {
    if (typeof hookInput.session_id !== 'string' || !hookInput.session_id) return null;
    return updated({ ...toolInput, [SESSION_ID_ARG]: hookInput.session_id });
  }
  if (!LISTENING_TOOLS.has(toolName)) return null;
  if (typeof hookInput.transcript_path !== 'string' || !hookInput.transcript_path) return null;
  return updated({ ...toolInput, [TRANSCRIPT_PATH_ARG]: hookInput.transcript_path });
}

function updated(updatedInput: Record<string, unknown>): PreToolUseOutput {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
