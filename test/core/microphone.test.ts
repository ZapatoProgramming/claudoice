import { describe, expect, it, vi } from 'vitest';
import { createMicrophoneSelection } from '../../src/core/microphone.js';

/** Micrófonos conectados que el test cambia a voluntad, como al enchufar o desconectar unos auriculares. */
function setup(initial: readonly string[]) {
  let connected = [...initial];
  const list = vi.fn(async () => connected);
  const selection = createMicrophoneSelection({ list });
  return {
    selection,
    list,
    connect: (...names: string[]) => {
      connected = [...connected, ...names];
    },
    disconnect: (name: string) => {
      connected = connected.filter((candidate) => candidate !== name);
    },
  };
}

describe('createMicrophoneSelection', () => {
  describe('begin', () => {
    it('con varios micrófonos pregunta cuál usar y no elige ninguno', async () => {
      const { selection } = setup(['MacBook Air', 'AirPods']);

      await expect(selection.begin()).resolves.toEqual({ available: ['MacBook Air', 'AirPods'] });
      expect(selection.pending()).toEqual({ available: ['MacBook Air', 'AirPods'] });
      expect(selection.chosen()).toBeUndefined();
    });

    it('con un solo micrófono lo elige sin preguntar', async () => {
      const { selection } = setup(['MacBook Air']);

      await expect(selection.begin()).resolves.toBeUndefined();
      expect(selection.pending()).toBeUndefined();
      expect(selection.chosen()).toBe('MacBook Air');
    });

    it('sin micrófonos que listar no pregunta: el error lo dará el micrófono al escuchar', async () => {
      const { selection } = setup([]);

      await expect(selection.begin()).resolves.toBeUndefined();
      expect(selection.pending()).toBeUndefined();
      expect(selection.chosen()).toBeUndefined();
    });

    it('vuelve a preguntar en cada conversación y recomienda el de la anterior', async () => {
      const { selection } = setup(['MacBook Air', 'AirPods']);
      await selection.begin();
      await selection.select('AirPods');

      await expect(selection.begin()).resolves.toEqual({ available: ['MacBook Air', 'AirPods'], last: 'AirPods' });
      expect(selection.chosen()).toBeUndefined();
    });

    it('no recomienda el de la vez anterior si ya no está conectado', async () => {
      const { selection, disconnect, connect } = setup(['MacBook Air', 'AirPods']);
      await selection.begin();
      await selection.select('AirPods');
      disconnect('AirPods');
      connect('iPhone');

      await expect(selection.begin()).resolves.toEqual({ available: ['MacBook Air', 'iPhone'] });
    });

    it('con la entrada fijada en la configuración no pregunta ni lista nada', async () => {
      const { selection, list } = setup(['MacBook Air', 'AirPods']);
      selection.configure({ ask: false });

      await expect(selection.begin()).resolves.toBeUndefined();
      expect(selection.pending()).toBeUndefined();
      expect(selection.chosen()).toBeUndefined();
      expect(list).not.toHaveBeenCalled();
    });

    it('olvida lo elegido a mitad de conversación aunque la entrada esté fijada', async () => {
      const { selection } = setup(['MacBook Air', 'AirPods']);
      selection.configure({ ask: false });
      await selection.select('AirPods');

      await selection.begin();
      expect(selection.chosen()).toBeUndefined();
    });
  });

  describe('select', () => {
    it('elige el micrófono y responde la pregunta pendiente', async () => {
      const { selection } = setup(['MacBook Air', 'AirPods']);
      await selection.begin();

      await expect(selection.select('AirPods')).resolves.toEqual({ status: 'ok', microphone: 'AirPods' });
      expect(selection.chosen()).toBe('AirPods');
      expect(selection.pending()).toBeUndefined();
    });

    it('acepta el nombre con otras mayúsculas o espacios y guarda el nombre real', async () => {
      const { selection } = setup(['Micrófono del MacBook Air', 'AirPods']);

      await expect(selection.select('  micrófono del macbook air ')).resolves.toEqual({
        status: 'ok',
        microphone: 'Micrófono del MacBook Air',
      });
      expect(selection.chosen()).toBe('Micrófono del MacBook Air');
    });

    it('si ya no está conectado devuelve los que hay y la pregunta pendiente los ofrece', async () => {
      const { selection, disconnect } = setup(['MacBook Air', 'AirPods', 'iPhone']);
      await selection.begin();
      disconnect('AirPods');

      await expect(selection.select('AirPods')).resolves.toEqual({ status: 'not_found', available: ['MacBook Air', 'iPhone'] });
      expect(selection.chosen()).toBeUndefined();
      expect(selection.pending()).toEqual({ available: ['MacBook Air', 'iPhone'] });
    });
  });

  describe('lost', () => {
    it('si el elegido se desconectó, deja de usarlo y pregunta con los que quedan', async () => {
      const { selection, disconnect } = setup(['MacBook Air', 'AirPods']);
      await selection.select('AirPods');
      disconnect('AirPods');

      await expect(selection.lost()).resolves.toEqual({ available: ['MacBook Air'], lost: 'AirPods' });
      expect(selection.chosen()).toBeUndefined();
      expect(selection.pending()).toEqual({ available: ['MacBook Air'], lost: 'AirPods' });
    });

    it('si el elegido sigue conectado, el fallo es otro: no pregunta', async () => {
      const { selection } = setup(['MacBook Air', 'AirPods']);
      await selection.select('AirPods');

      await expect(selection.lost()).resolves.toBeUndefined();
      expect(selection.chosen()).toBe('AirPods');
      expect(selection.pending()).toBeUndefined();
    });

    it('sin micrófono elegido no hay nada que se haya desconectado', async () => {
      const { selection, list } = setup(['MacBook Air', 'AirPods']);

      await expect(selection.lost()).resolves.toBeUndefined();
      expect(list).not.toHaveBeenCalled();
    });

    it('si vuelve a conectarse, la siguiente conversación lo recomienda', async () => {
      const { selection, disconnect, connect } = setup(['MacBook Air', 'AirPods']);
      await selection.select('AirPods');
      disconnect('AirPods');
      await selection.lost();
      connect('AirPods');

      await expect(selection.begin()).resolves.toEqual({ available: ['MacBook Air', 'AirPods'], last: 'AirPods' });
    });
  });
});
