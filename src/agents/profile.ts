import { VoiceError } from '../core/errors.js';

/** Lo que cambia al presentar la misma conversación en otro cliente/agente. No contiene lógica de audio. */
export interface AgentProfile {
  readonly id: string;
  readonly displayName: string;
  readonly assistantLabel: string;
  readonly converseCommand?: string;
  readonly toolPrefix: string;
  /** `host`: un hook muestra las transcripciones; `assistant`: el modelo debe escribirlas. */
  readonly transcriptDisplay: 'host' | 'assistant';
  /** Variable que el host usa para identificar el proyecto. Sin ella se usa el cwd. */
  readonly projectDirectoryEnv?: string;
}

export const genericAgent: AgentProfile = {
  id: 'generic',
  displayName: 'Asistente',
  assistantLabel: 'Asistente',
  toolPrefix: '',
  transcriptDisplay: 'assistant',
};

export const claudeCodeAgent: AgentProfile = {
  id: 'claude-code',
  displayName: 'Claude Code',
  assistantLabel: 'Claude',
  converseCommand: '/claudoice:converse',
  toolPrefix: 'mcp__plugin_claudoice_claudoice__',
  transcriptDisplay: 'host',
  projectDirectoryEnv: 'CLAUDE_PROJECT_DIR',
};

/** Perfil MCP de OpenCode; el aislamiento por sessionID lo proporciona el adaptador TUI nativo. */
export const opencodeAgent: AgentProfile = {
  id: 'opencode',
  displayName: 'OpenCode',
  assistantLabel: 'Asistente',
  toolPrefix: 'claudoice_',
  transcriptDisplay: 'assistant',
};

export const builtinAgents: readonly AgentProfile[] = [genericAgent, claudeCodeAgent, opencodeAgent];

export function resolveAgentProfile(id: string): AgentProfile {
  const profile = builtinAgents.find((candidate) => candidate.id === id);
  if (!profile) {
    throw new VoiceError(
      'CONFIG_INVALID',
      `Agente desconocido en CLAUDOICE_AGENT: ${id}. Disponibles: ${builtinAgents.map((agent) => agent.id).join(', ')}.`,
    );
  }
  return profile;
}
