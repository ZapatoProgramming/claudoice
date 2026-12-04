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

  it('explica que speak devuelve al momento y, en Claude Code, cómo describir los pasos que se narran', () => {
    const command = createClaudeConverseCommand();
    expect(command).toContain('devuelve al momento');
    expect(command).not.toContain('Al terminar de hablar, `speak` ya deja el micrófono escuchando');
    expect(command).toContain('## Narración de los pasos');
    expect(command).toContain('"Ahora voy a medir cuánto tarda Whisper."');
    expect(command).toContain('**Como lo diría una persona**');
    expect(createConversationPrompt(opencodeAgent)).not.toContain('## Narración de los pasos');
    expect(createConversationPrompt(opencodeAgent)).toContain('devuelve al momento');
  });

  it('pregunta si el usuario va a hablar o a escribir y conversa por escrito sin micrófono', () => {
    const command = createClaudeConverseCommand();
    expect(command).toContain('¿Va a hablar o solo a escribir?');
    expect(command.indexOf('## Modo de entrada')).toBeGreaterThan(-1);
    expect(command.indexOf('## Modo de entrada')).toBeLessThan(command.indexOf('## Inicio'));
    expect(command).toContain('input: "text"');
    expect(command).toContain('## Cambiar de modo');

    const written = command.slice(command.indexOf('## Bucle por escrito'), command.indexOf('## Cambiar de modo'));
    expect(written).toContain('no llames a `listen` ni a `ask`');
    expect(written).toContain('listenAfter: false');
    expect(written).toContain('Termina el turno');
    expect(written).toContain('end_voice');

    // Ninguna regla devuelve al bucle de voz desde el bucle por escrito.
    expect(command).toContain('`input_paused`');
    expect(command).toContain('paso 2 del **Bucle por escrito**');
    const greeting = command.slice(command.indexOf('## Saludo'), command.indexOf('## Bucle'));
    expect(greeting).toContain('termina el turno');

    const instructions = createServerInstructions(claudeCodeAgent);
    expect(instructions).toContain('input: "text"');
    expect(instructions).toContain('input: "voice"');
    expect(instructions).not.toContain('La única excepción es el micrófono');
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
