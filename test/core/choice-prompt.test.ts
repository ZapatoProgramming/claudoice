import { describe, expect, it } from 'vitest';
import { formatChoicePrompt } from '../../src/core/choice-prompt.js';

describe('formatChoicePrompt', () => {
  it('lee la pregunta y las opciones numeradas con su aclaración', () => {
    expect(
      formatChoicePrompt({
        question: '¿Qué motor de voz usamos?',
        options: [
          { label: 'Whisper local', description: 'gratis' },
          { label: 'ElevenLabs', description: 'más preciso, de pago.' },
          { label: 'macOS nativo' },
        ],
      }),
    ).toBe('¿Qué motor de voz usamos? Uno, Whisper local: gratis. Dos, ElevenLabs: más preciso, de pago. Tres, macOS nativo.');
  });

  it('menciona la opción recomendada', () => {
    expect(
      formatChoicePrompt({ question: '¿Seguimos?', options: [{ label: 'Sí' }, { label: 'No' }], recommended: 2 }),
    ).toBe('¿Seguimos? Uno, Sí. Dos, No. Te recomiendo la opción dos.');
  });

  it('cierra la pregunta con signo de interrogación si le falta puntuación', () => {
    expect(formatChoicePrompt({ question: '  ¿Qué base de datos  ', options: [{ label: 'A' }, { label: 'B' }] })).toBe(
      '¿Qué base de datos? Uno, A. Dos, B.',
    );
  });

  it('no duplica la puntuación final de las etiquetas', () => {
    expect(formatChoicePrompt({ question: 'Elige.', options: [{ label: 'Postgres;' }, { label: 'SQLite:' }] })).toBe(
      'Elige. Uno, Postgres. Dos, SQLite.',
    );
  });
});
