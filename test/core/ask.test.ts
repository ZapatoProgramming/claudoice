import { describe, expect, it } from 'vitest';
import { createAsk, type AskRequest } from '../../src/core/ask.js';
import type { ListenRequest, ListenResult } from '../../src/core/listen.js';
import type { SpeakRequest } from '../../src/core/speak.js';

const question: AskRequest = {
  question: '¿Qué motor usamos?',
  options: [{ label: 'Whisper local' }, { label: 'ElevenLabs' }],
};
const PROMPT = '¿Qué motor usamos? Uno, Whisper local. Dos, ElevenLabs.';

function setup(heard: ListenResult[]) {
  const spoken: SpeakRequest[] = [];
  const listened: ListenRequest[] = [];
  const queue = [...heard];
  const ask = createAsk({
    speak: async (request) => {
      spoken.push(request);
    },
    listen: async (request = {}) => {
      listened.push(request);
      const next = queue.shift();
      if (!next) throw new Error('listen llamado más veces de lo esperado');
      return next;
    },
  });
  return { ask, spoken, listened };
}

describe('createAsk', () => {
  it('lee la pregunta, escucha y devuelve la opción elegida', async () => {
    const { ask, spoken } = setup([{ status: 'ok', text: 'la dos' }]);

    await expect(ask(question)).resolves.toEqual({
      status: 'selected',
      option: 2,
      label: 'ElevenLabs',
      text: 'la dos',
    });
    expect(spoken.map((s) => s.text)).toEqual([PROMPT]);
  });

  it('pasa signal y maxSeconds a speak y listen', async () => {
    const controller = new AbortController();
    const { ask, spoken, listened } = setup([{ status: 'ok', text: 'uno' }]);

    await ask({ ...question, signal: controller.signal, maxSeconds: 20 });

    expect(spoken[0]!.signal).toBe(controller.signal);
    expect(listened[0]).toEqual({ signal: controller.signal, maxSeconds: 20 });
  });

  it('relee la pregunta cuando el usuario pide repetir', async () => {
    const { ask, spoken } = setup([
      { status: 'ok', text: 'repite' },
      { status: 'ok', text: 'Whisper' },
    ]);

    await expect(ask(question)).resolves.toMatchObject({ status: 'selected', option: 1 });
    expect(spoken.map((s) => s.text)).toEqual([PROMPT, PROMPT]);
  });

  it('deja de repetir tras maxRepeats y devuelve unclear', async () => {
    const { ask, spoken } = setup([
      { status: 'ok', text: 'repite' },
      { status: 'ok', text: 'repite' },
      { status: 'ok', text: 'repite' },
    ]);

    await expect(ask(question)).resolves.toEqual({ status: 'unclear', text: 'repite' });
    expect(spoken).toHaveLength(3);
  });

  it('vuelve a escuchar una vez si nadie contesta', async () => {
    const { ask, listened } = setup([{ status: 'no_speech' }, { status: 'ok', text: 'la uno' }]);

    await expect(ask(question)).resolves.toMatchObject({ status: 'selected', option: 1 });
    expect(listened).toHaveLength(2);
  });

  it('devuelve no_answer si sigue sin contestar', async () => {
    const { ask } = setup([{ status: 'no_speech' }, { status: 'no_speech' }]);
    await expect(ask(question)).resolves.toEqual({ status: 'no_answer' });
  });

  it('devuelve unclear con el texto si no encaja con una única opción', async () => {
    const { ask } = setup([{ status: 'ok', text: 'ninguna, usa Deepgram' }]);
    await expect(ask(question)).resolves.toEqual({ status: 'unclear', text: 'ninguna, usa Deepgram' });
  });

  it('respeta la frase de salida', async () => {
    const { ask } = setup([{ status: 'exit', text: 'adiós' }]);
    await expect(ask(question)).resolves.toEqual({ status: 'exit', text: 'adiós' });
  });

  it('prioriza una opción cuyo nombre coincide con una frase de salida', async () => {
    const { ask } = setup([{ status: 'exit', text: 'Termina' }]);
    const request: AskRequest = { question: '¿Qué hago?', options: [{ label: 'Sigue' }, { label: 'Termina' }] };

    await expect(ask(request)).resolves.toMatchObject({ status: 'selected', option: 2, label: 'Termina' });
  });

  it.each<[string, AskRequest]>([
    ['una sola opción', { question: '¿Sí?', options: [{ label: 'Sí' }] }],
    ['cinco opciones', { question: '¿Cuál?', options: ['a', 'b', 'c', 'd', 'e'].map((label) => ({ label })) }],
    ['pregunta vacía', { question: '  ', options: [{ label: 'A' }, { label: 'B' }] }],
    ['etiqueta vacía', { question: '¿Cuál?', options: [{ label: 'A' }, { label: ' ' }] }],
    ['recomendada fuera de rango', { question: '¿Cuál?', options: [{ label: 'A' }, { label: 'B' }], recommended: 3 }],
  ])('rechaza %s con INVALID_INPUT sin hablar', async (_, request) => {
    const { ask, spoken } = setup([]);
    await expect(ask(request)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(spoken).toHaveLength(0);
  });
});
