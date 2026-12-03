import { describe, expect, it } from 'vitest';
import { splitSentences } from '../../src/core/sentences.js';

describe('splitSentences', () => {
  it('parte en frases y deja sola la primera aunque sea corta', () => {
    expect(splitSentences('Sí. En local está Parakeet. Eso sí, el texto llegaría antes.')).toEqual([
      'Sí.',
      'En local está Parakeet.',
      'Eso sí, el texto llegaría antes.',
    ]);
  });

  it('no parte los números con coma ni con punto', () => {
    expect(splitSentences('Tarda 0,67 s y la versión 3.5 va bien.')).toEqual(['Tarda 0,67 s y la versión 3.5 va bien.']);
  });

  it('no parte tras una abreviatura', () => {
    expect(splitSentences('Hable con el Sr. Pérez mañana. Luego seguimos con lo demás.')).toEqual([
      'Hable con el Sr. Pérez mañana.',
      'Luego seguimos con lo demás.',
    ]);
  });

  it('une la última frase corta a la anterior', () => {
    expect(splitSentences('¿Le parece bien así? ¡Hecho!')).toEqual(['¿Le parece bien así? ¡Hecho!']);
  });

  it('parte en los saltos de línea', () => {
    expect(splitSentences('Primera línea sin punto\nSegunda línea también')).toEqual([
      'Primera línea sin punto',
      'Segunda línea también',
    ]);
  });

  it('parte tras los puntos suspensivos', () => {
    expect(splitSentences('Bueno… veamos qué pasa aquí dentro.')).toEqual(['Bueno…', 'veamos qué pasa aquí dentro.']);
  });

  it('une una frase corta intermedia a la siguiente', () => {
    expect(splitSentences('Hecho. Ya. Ahora reviso la compilación entera.')).toEqual([
      'Hecho.',
      'Ya. Ahora reviso la compilación entera.',
    ]);
  });

  it('devuelve una lista vacía si no hay nada que decir', () => {
    expect(splitSentences('   ')).toEqual([]);
    expect(splitSentences('...')).toEqual([]);
  });

  it('deja entero un texto largo sin puntuación', () => {
    const text = Array.from({ length: 50 }, () => 'palabra').join(' ');
    expect(splitSentences(text)).toEqual([text]);
  });
});
