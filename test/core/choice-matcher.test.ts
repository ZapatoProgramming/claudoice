import { describe, expect, it } from 'vitest';
import { matchChoice } from '../../src/core/choice-matcher.js';

const engines = [{ label: 'Whisper local' }, { label: 'ElevenLabs' }, { label: 'macOS nativo' }];
const yesNo = [{ label: 'Sí' }, { label: 'No' }];

describe('matchChoice', () => {
  describe('por número u ordinal', () => {
    it.each([
      ['uno', 0],
      ['La dos.', 1],
      ['opción 3', 2],
      ['2', 1],
      ['la primera', 0],
      ['la segunda', 1],
      ['La tercera, por favor', 2],
      ['la última', 2],
      ['creo que me quedo con la opción dos', 1],
      ['prefiero la uno', 0],
    ])('"%s" → opción %i', (answer, index) => {
      expect(matchChoice(answer, engines)).toEqual({ kind: 'selected', index });
    });

    it('no toma como elección un ordinal suelto dentro de una frase larga', () => {
      expect(matchChoice('primero quiero saber cuánto cuesta', engines)).toEqual({ kind: 'unclear' });
    });

    it('trata un número fuera de rango como unclear', () => {
      expect(matchChoice('cuatro', engines)).toEqual({ kind: 'unclear' });
    });
  });

  describe('por nombre', () => {
    it.each([
      ['la de ElevenLabs', 1],
      ['Whisper', 0],
      ['el nativo de macOS', 2],
      ['la dos, ElevenLabs', 1],
      ['whisper local, sin duda', 0],
      // Whisper transcribe "ElevenLabs" como "Eleven Labs" (comprobado con audio real).
      ['La de Eleven Labs.', 1],
      ['mac os nativo', 2],
    ])('"%s" → opción %i', (answer, index) => {
      expect(matchChoice(answer, engines)).toEqual({ kind: 'selected', index });
    });

    it('reconoce el nombre junto aunque la etiqueta venga separada', () => {
      const options = [{ label: 'Eleven Labs' }, { label: 'Deepgram' }];
      expect(matchChoice('la de ElevenLabs', options)).toEqual({ kind: 'selected', index: 0 });
    });

    it.each([
      ['Sí', 0],
      ['No.', 1],
      ['sí, claro', 0],
      ['no, gracias', 1],
    ])('etiquetas cortas: "%s" → opción %i', (answer, index) => {
      expect(matchChoice(answer, yesNo)).toEqual({ kind: 'selected', index });
    });
  });

  describe('repetir', () => {
    it.each(['repite', '¿Puedes repetirlo?', 'no te oí', 'otra vez', '¿Cómo dices?'])('"%s" → repeat', (answer) => {
      expect(matchChoice(answer, engines)).toEqual({ kind: 'repeat' });
    });
  });

  describe('dudoso', () => {
    it.each([
      'ninguna, prefiero Deepgram',
      'la uno o la dos',
      'no sé',
      'las dos',
      'depende del precio',
      'pizza',
      '',
    ])('"%s" → unclear', (answer) => {
      expect(matchChoice(answer, engines)).toEqual({ kind: 'unclear' });
    });

    it('no confunde "no sé" con la opción "No"', () => {
      expect(matchChoice('no sé', yesNo)).toEqual({ kind: 'unclear' });
    });

    it('acepta una opción cuyo nombre es una palabra de duda', () => {
      const options = [{ label: 'Solo una' }, { label: 'Las dos' }];
      expect(matchChoice('las dos', options)).toEqual({ kind: 'selected', index: 1 });
    });
  });
});
