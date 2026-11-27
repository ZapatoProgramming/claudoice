import { describe, expect, it } from 'vitest';
import { echoTranscript } from '../../../src/agents/claude-code/transcript-echo.js';

const LISTEN = 'mcp__plugin_claudoice_claudoice__listen';
const ASK = 'mcp__plugin_claudoice_claudoice__ask';

function hookInput(toolName: string, result: unknown) {
  return { tool_name: toolName, tool_response: [{ type: 'text', text: JSON.stringify(result) }] };
}

describe('echoTranscript', () => {
  it('muestra lo que dijo el usuario en listen', () => {
    expect(echoTranscript(hookInput(LISTEN, { status: 'ok', text: 'Corrige el login' }))).toEqual({
      systemMessage: 'Tú: Corrige el login',
    });
  });

  it('muestra también la frase de salida y las respuestas de ask', () => {
    expect(echoTranscript(hookInput(LISTEN, { status: 'exit', text: 'ya está, adiós' }))?.systemMessage).toBe(
      'Tú: ya está, adiós',
    );
    expect(
      echoTranscript(hookInput(ASK, { status: 'selected', option: 2, label: 'No', text: 'la segunda' }))?.systemMessage,
    ).toBe('Tú: la segunda');
    expect(echoTranscript(hookInput(ASK, { status: 'unclear', text: 'usa Deepgram' }))?.systemMessage).toBe(
      'Tú: usa Deepgram',
    );
  });

  it('acepta la respuesta como texto plano o como { content: [...] }', () => {
    const result = JSON.stringify({ status: 'ok', text: 'hola' });
    expect(echoTranscript({ tool_name: LISTEN, tool_response: result })?.systemMessage).toBe('Tú: hola');
    expect(
      echoTranscript({ tool_name: LISTEN, tool_response: { content: [{ type: 'text', text: result }] } })
        ?.systemMessage,
    ).toBe('Tú: hola');
  });

  it('no muestra nada si no hay transcripción', () => {
    expect(echoTranscript(hookInput(LISTEN, { status: 'no_speech' }))).toBeNull();
    expect(echoTranscript(hookInput(LISTEN, { status: 'paused' }))).toBeNull();
    expect(echoTranscript(hookInput(ASK, { status: 'no_answer' }))).toBeNull();
    expect(echoTranscript(hookInput(LISTEN, { status: 'ok', text: '   ' }))).toBeNull();
  });

  it('ignora otras herramientas, errores y entradas mal formadas', () => {
    expect(echoTranscript(hookInput('mcp__plugin_claudoice_claudoice__speak', { status: 'ok' }))).toBeNull();
    expect(echoTranscript({ tool_name: LISTEN, tool_response: [{ type: 'text', text: '[MIC_FAILED] sin micro' }] })).toBeNull();
    expect(echoTranscript({ tool_name: LISTEN })).toBeNull();
    expect(echoTranscript(null)).toBeNull();
  });
});
