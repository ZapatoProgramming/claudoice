import { describe, expect, it } from 'vitest';
import { MAX_STEP_CHARS, parseChannelMessage } from '../../src/core/channel.js';

describe('parseChannelMessage', () => {
  it('lee un paso', () => {
    expect(parseChannelMessage('{"v":1,"session":"s1","type":"step","text":"Mido Whisper"}')).toEqual({
      v: 1,
      session: 's1',
      type: 'step',
      text: 'Mido Whisper',
    });
  });

  it('lee una interrupción', () => {
    expect(parseChannelMessage('{"v":1,"session":"s1","type":"interrupt"}')).toEqual({
      v: 1,
      session: 's1',
      type: 'interrupt',
    });
  });

  it.each([
    ['JSON roto', '{"v":1,'],
    ['otra versión', '{"v":2,"session":"s1","type":"interrupt"}'],
    ['sesión vacía', '{"v":1,"session":"","type":"interrupt"}'],
    ['tipo desconocido', '{"v":1,"session":"s1","type":"shout"}'],
    ['paso sin texto', '{"v":1,"session":"s1","type":"step"}'],
    ['paso con texto vacío', '{"v":1,"session":"s1","type":"step","text":"  "}'],
    ['algo que no es un objeto', '"hola"'],
  ])('rechaza %s', (_, line) => {
    expect(parseChannelMessage(line)).toBeNull();
  });

  it(`recorta un paso largo a ${MAX_STEP_CHARS} caracteres`, () => {
    const message = parseChannelMessage(JSON.stringify({ v: 1, session: 's1', type: 'step', text: 'a'.repeat(400) }));
    expect(message).toMatchObject({ type: 'step', text: 'a'.repeat(150) });
  });
});
