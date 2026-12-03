import { MAX_STEP_CHARS, type ChannelMessage } from '../../core/channel.js';

/** Herramientas cuya descripción cuenta lo que Claude está haciendo. Lecturas y ediciones no llevan descripción. */
const NARRATED_TOOLS = new Set(['Bash', 'Agent', 'Task']);

/**
 * Adaptador de Claude Code: traduce la entrada de un hook al mensaje del canal de voz. Un comando o un agente con
 * descripción es un paso que contar; un mensaje del usuario interrumpe lo que esté sonando. Lo demás, `null`.
 */
export function narrationFor(hookInput: unknown): ChannelMessage | null {
  if (!isRecord(hookInput)) return null;
  const session = hookInput.session_id;
  if (typeof session !== 'string' || session === '') return null;

  if (hookInput.hook_event_name === 'UserPromptSubmit') return { v: 1, session, type: 'interrupt' };
  if (hookInput.hook_event_name !== 'PreToolUse') return null;
  if (typeof hookInput.tool_name !== 'string' || !NARRATED_TOOLS.has(hookInput.tool_name)) return null;

  const description = isRecord(hookInput.tool_input) ? hookInput.tool_input.description : undefined;
  if (typeof description !== 'string' || description.trim() === '') return null;
  return { v: 1, session, type: 'step', text: description.trim().slice(0, MAX_STEP_CHARS) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
