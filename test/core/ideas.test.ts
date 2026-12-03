import { describe, expect, it } from 'vitest';
import { splitIdeas } from '../../src/core/ideas.js';

describe('splitIdeas', () => {
  it('deja juntas las frases de una misma línea: suenan seguidas, con su entonación', () => {
    expect(splitIdeas('Así es. Antes esperaba a que sonara todo; ahora devuelvo al momento. Esta es la prueba.')).toEqual([
      'Así es. Antes esperaba a que sonara todo; ahora devuelvo al momento. Esta es la prueba.',
    ]);
  });

  it('parte en los saltos de línea: cada línea es una idea aparte', () => {
    expect(splitIdeas('He corregido la validación del email.\nPor cierto, la compilación sigue fallando.')).toEqual([
      'He corregido la validación del email.',
      'Por cierto, la compilación sigue fallando.',
    ]);
  });

  it('ignora las líneas en blanco y las que no tienen nada que decir', () => {
    expect(splitIdeas('Primera idea completa.\n\n...\n  Segunda idea completa.  ')).toEqual([
      'Primera idea completa.',
      'Segunda idea completa.',
    ]);
  });

  it('une una línea corta a la siguiente, también la primera', () => {
    expect(splitIdeas('Así es.\nAntes esperaba a que sonara todo.')).toEqual(['Así es. Antes esperaba a que sonara todo.']);
  });

  it('une la última línea corta a la anterior', () => {
    expect(splitIdeas('¿Le parece bien así?\n¡Hecho!')).toEqual(['¿Le parece bien así? ¡Hecho!']);
  });

  it('devuelve una lista vacía si no hay nada que decir', () => {
    expect(splitIdeas('   ')).toEqual([]);
    expect(splitIdeas('...\n\n')).toEqual([]);
  });
});
