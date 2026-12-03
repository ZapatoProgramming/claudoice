import { describe, expect, it } from 'vitest';
import { withTranscriptPath } from '../../../src/agents/claude-code/transcript-path.js';

const LISTEN = 'mcp__plugin_claudoice_claudoice__listen';
const ASK = 'mcp__plugin_claudoice_claudoice__ask';
const SPEAK = 'mcp__plugin_claudoice_claudoice__speak';
const START = 'mcp__plugin_claudoice_claudoice__start_voice';
const TRANSCRIPT = '/Users/u/.claude/projects/p/sesion.jsonl';

describe('withTranscriptPath', () => {
  it('añade la ruta del transcript a listen conservando sus argumentos', () => {
    expect(withTranscriptPath({ tool_name: LISTEN, tool_input: { maxSeconds: 30 }, transcript_path: TRANSCRIPT })).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        updatedInput: { maxSeconds: 30, transcriptPath: TRANSCRIPT },
      },
    });
  });

  it('también a ask', () => {
    const input = { question: '¿Cuál?', options: [{ label: 'Una' }, { label: 'Otra' }] };
    expect(withTranscriptPath({ tool_name: ASK, tool_input: input, transcript_path: TRANSCRIPT })?.hookSpecificOutput.updatedInput)
      .toEqual({ ...input, transcriptPath: TRANSCRIPT });
  });

  it('añade el id de la sesión a start_voice conservando sus argumentos', () => {
    expect(
      withTranscriptPath({ tool_name: START, tool_input: { input: 'text' }, session_id: 'abc', transcript_path: TRANSCRIPT }),
    ).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        updatedInput: { input: 'text', sessionId: 'abc' },
      },
    });
  });

  it('no toca start_voice sin id de sesión', () => {
    expect(withTranscriptPath({ tool_name: START, tool_input: {}, transcript_path: TRANSCRIPT })).toBeNull();
  });

  it('no toca otras herramientas ni llamadas sin transcript', () => {
    expect(withTranscriptPath({ tool_name: SPEAK, tool_input: { text: 'hola' }, transcript_path: TRANSCRIPT })).toBeNull();
    expect(withTranscriptPath({ tool_name: LISTEN, tool_input: {} })).toBeNull();
    expect(withTranscriptPath('no es json')).toBeNull();
  });
});
