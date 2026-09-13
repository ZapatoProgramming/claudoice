import { describe, expect, it } from 'vitest';
import { createTranscriptPolicy, normalize } from '../../src/core/transcript-policy.js';

const policy = createTranscriptPolicy();

describe('normalize', () => {
  it('quita tildes, puntuación y mayúsculas', () => {
    expect(normalize('  ¡Adiós, Claude!  ')).toBe('adios claude');
  });
});

describe('transcript policy', () => {
  it('devuelve ok con el texto limpio', () => {
    expect(policy(' ¿Qué hace la función login? ')).toEqual({ status: 'ok', text: '¿Qué hace la función login?' });
  });

  it.each(['', '   ', '[Música]', '(música)', '*risas*', '[BLANK_AUDIO]', '...'])(
    'trata "%s" como no_speech',
    (raw) => {
      expect(policy(raw)).toEqual({ status: 'no_speech' });
    },
  );

  it.each([
    'Subtítulos realizados por la comunidad de Amara.org',
    'Subtitulado por Juan Pérez',
    'La Iglesia de Jesucristo de los Santos de los Últimos Días La Iglesia de Jesucristo de los Últimos Días',
    'Gracias por ver el video.',
    '¡Suscríbete al canal!',
    'Thanks for watching!',
  ])('filtra la alucinación "%s"', (raw) => {
    expect(policy(raw)).toEqual({ status: 'no_speech' });
  });

  it('elimina etiquetas de sonido que acompañan a texto real', () => {
    expect(policy('[Música] abre el archivo')).toEqual({ status: 'ok', text: 'abre el archivo' });
  });

  it.each(['Adiós.', 'salir', 'SALIR!', 'Ok, adiós', 'Gracias Claude, hasta luego', 'para ya', 'Termina.'])(
    'reconoce "%s" como salida',
    (raw) => {
      expect(policy(raw).status).toBe('exit');
    },
  );

  it.each(['termina el test de login', '¿Cómo salir de vim?', 'el fin del archivo', 'ok', 'gracias'])(
    'no confunde "%s" con una salida',
    (raw) => {
      expect(policy(raw).status).toBe('ok');
    },
  );

  it('acepta frases de salida personalizadas', () => {
    const custom = createTranscriptPolicy({ exitPhrases: ['cambio y fuera'] });
    expect(custom('Cambio y fuera.').status).toBe('exit');
    expect(custom('adiós').status).toBe('ok');
  });
});
