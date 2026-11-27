import { describe, expect, it } from 'vitest';
import { createClaudeConverseCommand } from '../../src/agents/claude-code/command.js';
import opencodeTui from '../../src/agents/opencode/tui.js';
import { claudeCodeAgent, genericAgent, opencodeAgent, type AgentProfile } from '../../src/agents/profile.js';
import { createConversationPrompt, createServerInstructions } from '../../src/conversation/prompt.js';

describe('conversación compartida entre agentes', () => {
  it('publica el módulo TUI con el contrato que carga OpenCode', () => {
    expect(opencodeTui.id).toBe('claudoice.voice');
    expect('server' in opencodeTui).toBe(false);
    expect(typeof opencodeTui.tui).toBe('function');
  });

  it('conserva el comando, los permisos y la presentación con hook de Claude Code', () => {
    const command = createClaudeConverseCommand();
    expect(command).toMatch(/^---\ndescription:/);
    expect(command).toContain('allowed-tools: mcp__plugin_claudoice_claudoice__start_voice');
    expect(command).toContain('mcp__plugin_claudoice_claudoice__set_microphone');
    expect(command).toContain('## Micrófono');
    expect(command).toContain('**Claude:**');
    expect(command).toContain('No lo repitas por texto: el plugin ya lo muestra en la terminal.');
    expect(command).toContain('Escriba /claudoice:converse para retomarla.');
    expect(command).toContain('$ARGUMENTS');
    expect(createServerInstructions(claudeCodeAgent)).toContain('no las dupliques');
  });

  it.each([genericAgent, opencodeAgent])('no promete hooks ni comandos de Claude Code en $id', (agent) => {
    const prompt = createConversationPrompt(agent);
    const instructions = createServerInstructions(agent);
    for (const text of [prompt, instructions]) {
      expect(text).not.toContain('**Claude:**');
      expect(text).not.toContain('/claudoice:converse');
      expect(text).not.toContain('mcp__plugin_');
      expect(text).not.toContain('el plugin ya lo muestra');
      expect(text).toContain('**Tú:**');
    }
    expect(prompt).toContain('**Asistente:**');
  });

  it('usa los nombres publicados por OpenCode y conserva la personalidad y los avisos de trabajo', () => {
    const prompt = createConversationPrompt(opencodeAgent, 'Hábleme en inglés.');
    expect(prompt).toContain('`listen` → `claudoice_listen`');
    expect(prompt).toContain('JARVIS');
    expect(prompt).toContain('## Avisos de trabajo largo');
    expect(prompt).toContain('listenAfter: false');
    expect(prompt).toContain('Hábleme en inglés.');
  });

  it('un nuevo host solo aporta su perfil para reutilizar el flujo', () => {
    const agent: AgentProfile = {
      id: 'custom',
      displayName: 'Mi IDE',
      assistantLabel: 'Copiloto',
      converseCommand: '/voice',
      toolPrefix: 'voice_',
      transcriptDisplay: 'assistant',
    };
    const prompt = createConversationPrompt(agent);
    expect(prompt).toContain('`ask` → `voice_ask`');
    expect(prompt).toContain('**Copiloto:**');
    expect(prompt).toContain('Escriba /voice para retomarla.');
    expect(prompt).toContain('**Tú:**');
  });
});
