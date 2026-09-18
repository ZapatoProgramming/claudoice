/** Herramientas que escuchan al usuario: lo que escriba mientras tanto debe cortarlas. */
const LISTENING_TOOLS = new Set(['listen', 'ask']);

/** Argumento que solo rellena este hook; el servidor MCP lo usa para vigilar lo que el usuario escribe. */
export const TRANSCRIPT_PATH_ARG = 'transcriptPath';

export interface PreToolUseOutput {
  readonly hookSpecificOutput: {
    readonly hookEventName: 'PreToolUse';
    readonly updatedInput: Record<string, unknown>;
  };
}

/**
 * Adaptador de Claude Code: añade la ruta del transcript a `listen` y `ask` desde el hook PreToolUse.
 * `updatedInput` sustituye la entrada entera, así que conserva los argumentos del modelo.
 * Devuelve null si la llamada no escucha o el hook no trae la ruta.
 */
export function withTranscriptPath(hookInput: unknown): PreToolUseOutput | null {
  if (!isRecord(hookInput) || typeof hookInput.tool_name !== 'string') return null;
  const toolName = hookInput.tool_name.split('__').at(-1) ?? '';
  if (!LISTENING_TOOLS.has(toolName)) return null;
  if (typeof hookInput.transcript_path !== 'string' || !hookInput.transcript_path) return null;

  const toolInput = isRecord(hookInput.tool_input) ? hookInput.tool_input : {};
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      updatedInput: { ...toolInput, [TRANSCRIPT_PATH_ARG]: hookInput.transcript_path },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
