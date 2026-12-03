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
  /**
   * `false` si el host nunca alterna entre voz y texto con `set_input_mode` (Claude Code corta la escucha con el
   * transcript): la herramienta no se publica y el modelo no ve un estado `input_paused` que nunca llegará.
   * Por defecto, `true`.
   */
  readonly hostInputControl?: boolean;
  /** Un hook del host envía la descripción de cada comando y agente para decirla en voz. Por defecto, `false`. */
  readonly narratesSteps?: boolean;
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
  hostInputControl: false,
  narratesSteps: true,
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
