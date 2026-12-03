import { existsSync, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CHANNEL_TIMEOUT_MS,
  channelPathFor,
  listenChannel,
  reapChannels,
  sendChannelMessage,
  type Channel,
} from '../../src/adapters/channel/socket-channel.js';
import type { ChannelMessage } from '../../src/core/channel.js';

let dir: string;
const open: Channel[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cv-'));
});

afterEach(async () => {
  for (const channel of open.splice(0)) await channel.close();
  await rm(dir, { recursive: true, force: true });
});

const step = (text: string): ChannelMessage => ({ v: 1, session: 's1', type: 'step', text });

/** Abre un canal que anota lo que recibe. */
async function listening(path = channelPathFor(4242, dir)) {
  const received: ChannelMessage[] = [];
  const channel = await listenChannel(path, (message) => received.push(message));
  open.push(channel);
  return { channel, received, path };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
};

describe('socket-channel', () => {
  it('nombra el socket por el pid', () => {
    expect(channelPathFor(4242, dir)).toBe(join(dir, '4242.sock'));
  });

  it('entrega los mensajes enviados', async () => {
    const { received, path } = await listening();
    await sendChannelMessage(path, step('Mido Whisper'));
    await until(() => received.length > 0);
    expect(received).toEqual([step('Mido Whisper')]);
  });

  it('descarta una línea inválida y sigue aceptando mensajes', async () => {
    const { received, path } = await listening();
    await new Promise<void>((resolve) => {
      const socket = createConnection(path, () => socket.end('esto no es JSON\n', resolve));
    });
    await sendChannelMessage(path, step('Después'));
    await until(() => received.length > 0);
    expect(received).toEqual([step('Después')]);
  });

  it('crea el socket solo para el usuario y lo borra al cerrar', async () => {
    const { channel, path } = await listening();
    expect(statSync(path).mode & 0o777).toBe(0o600);
    await channel.close();
    expect(existsSync(path)).toBe(false);
  });

  it('sustituye un archivo viejo en la misma ruta', async () => {
    const path = channelPathFor(4242, dir);
    await writeFile(path, 'resto de otro proceso');
    const { received } = await listening(path);
    await sendChannelMessage(path, step('Hola'));
    await until(() => received.length > 0);
    expect(received).toEqual([step('Hola')]);
  });

  it('enviar a una ruta sin socket resuelve sin error y enseguida', async () => {
    const started = Date.now();
    await expect(sendChannelMessage(join(dir, 'nadie.sock'), step('Hola'))).resolves.toBeUndefined();
    expect(Date.now() - started).toBeLessThan(CHANNEL_TIMEOUT_MS);
  });

  it('enviar a un socket huérfano resuelve sin error y enseguida', async () => {
    const { channel, path } = await listening();
    channel.closeSync();
    await writeFile(path, '');
    const started = Date.now();
    await expect(sendChannelMessage(path, step('Hola'))).resolves.toBeUndefined();
    expect(Date.now() - started).toBeLessThan(CHANNEL_TIMEOUT_MS);
  });

  it('reapChannels borra los sockets de procesos muertos y conserva los vivos', async () => {
    await writeFile(join(dir, '101.sock'), '');
    await writeFile(join(dir, '202.sock'), '');
    await writeFile(join(dir, 'otro.txt'), '');
    await expect(reapChannels(dir, (pid) => pid === 101)).resolves.toBe(1);
    expect(existsSync(join(dir, '101.sock'))).toBe(true);
    expect(existsSync(join(dir, '202.sock'))).toBe(false);
    expect(existsSync(join(dir, 'otro.txt'))).toBe(true);
  });

  it('reapChannels sin carpeta no hace nada', async () => {
    await expect(reapChannels(join(dir, 'no-existe'))).resolves.toBe(0);
  });
});
