import { describe, expect, it } from 'vitest';
import { narrationFor } from '../../../src/agents/claude-code/narration.js';

const preToolUse = (tool_name: string, tool_input: Record<string, unknown>) => ({
  hook_event_name: 'PreToolUse',
  session_id: 's1',
  tool_name,
  tool_input,
});

describe('narrationFor', () => {
  it('narra la descripción de un comando', () => {
    expect(narrationFor(preToolUse('Bash', { command: 'node stt.mjs', description: 'Mido cuánto tarda Whisper' }))).toEqual({
      v: 1,
      session: 's1',
      type: 'step',
      text: 'Mido cuánto tarda Whisper',
    });
  });

  it.each(['Agent', 'Task'])('narra la descripción de un agente (%s)', (tool) => {
    expect(narrationFor(preToolUse(tool, { description: 'Reviso la autenticación', prompt: '…' }))).toMatchObject({
      type: 'step',
      text: 'Reviso la autenticación',
    });
  });

  it('no narra un comando sin descripción o con una vacía', () => {
    expect(narrationFor(preToolUse('Bash', { command: 'ls' }))).toBeNull();
    expect(narrationFor(preToolUse('Bash', { command: 'ls', description: '   ' }))).toBeNull();
  });

  it('no narra lecturas, ediciones ni las herramientas de voz', () => {
    expect(narrationFor(preToolUse('Read', { file_path: '/a.ts', description: 'x' }))).toBeNull();
    expect(narrationFor(preToolUse('Edit', { file_path: '/a.ts' }))).toBeNull();
    expect(narrationFor(preToolUse('mcp__plugin_claudoice_claudoice__speak', { text: 'Hola' }))).toBeNull();
  });

  it('recorta una descripción larga a 150 caracteres', () => {
    const message = narrationFor(preToolUse('Bash', { command: 'ls', description: 'b'.repeat(400) }));
    expect(message).toMatchObject({ text: 'b'.repeat(150) });
  });

  it('un mensaje enviado por el usuario interrumpe', () => {
    expect(narrationFor({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'para' })).toEqual({
      v: 1,
      session: 's1',
      type: 'interrupt',
    });
  });

  it('sin id de sesión o con una entrada que no es un objeto, no envía nada', () => {
    expect(narrationFor({ hook_event_name: 'UserPromptSubmit', prompt: 'para' })).toBeNull();
    expect(narrationFor({ ...preToolUse('Bash', { description: 'Mido' }), session_id: '' })).toBeNull();
    expect(narrationFor('no es json')).toBeNull();
    expect(narrationFor(null)).toBeNull();
  });
});
