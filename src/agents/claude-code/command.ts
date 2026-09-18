import { createConversationPrompt, VOICE_TOOL_NAMES } from '../../conversation/prompt.js';
import { claudeCodeAgent } from '../profile.js';

/** El formato de comandos y los permisos pertenecen al adaptador de Claude Code. */
export function createClaudeConverseCommand(): string {
  return [
    '---',
    'description: Conversación por voz con Claude (escucha → responde en voz → vuelve a escuchar)',
    `allowed-tools: ${VOICE_TOOL_NAMES.map((name) => `${claudeCodeAgent.toolPrefix}${name}`).join(', ')}`,
    '---',
    '',
    '<!-- Generado por npm run build desde src/conversation/prompt.ts. Edita la fuente, no este archivo. -->',
    '',
    createConversationPrompt(claudeCodeAgent, '$ARGUMENTS'),
  ].join('\n');
}
