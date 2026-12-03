import { rmSync } from 'node:fs';
import { chmod, mkdir, readdir, rm } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseChannelMessage, type ChannelMessage } from '../../core/channel.js';
import { processIsAlive } from '../shared/process.js';

export const DEFAULT_CHANNELS_DIR = join(homedir(), '.cache', 'claudoice', 'channels');

/** Lo que un hook espera como mucho al servidor: nunca debe retrasar la herramienta. */
export const CHANNEL_TIMEOUT_MS = 300;

/** Límite de una línea: un mensaje válido es mucho más corto. */
const MAX_LINE_BYTES = 4_096;

const SOCKET_NAME = /^(\d+)\.sock$/;

/** Un socket por proceso servidor: así los de procesos muertos se reconocen por el nombre. */
export function channelPathFor(pid: number, dir: string = DEFAULT_CHANNELS_DIR): string {
  return join(dir, `${pid}.sock`);
}

export interface Channel {
  close(): Promise<void>;
  /** Para `process.on('exit')`, donde no se puede esperar a promesas. */
  closeSync(): void;
}

/**
 * Escucha mensajes en un socket Unix: una línea JSON por conexión, sin respuesta. Solo el usuario puede escribir en
 * él. Un archivo que ya ocupe la ruta (un proceso anterior con el mismo pid) se sustituye.
 */
export async function listenChannel(path: string, onMessage: (message: ChannelMessage) => void): Promise<Channel> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await rm(path, { force: true });

  const server = createServer((socket) => {
    let buffered = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buffered += chunk;
      if (buffered.length > MAX_LINE_BYTES) socket.destroy();
    });
    socket.on('end', () => {
      const message = parseChannelMessage(buffered.split('\n')[0] ?? '');
      if (message) onMessage(message);
    });
    socket.on('error', () => {
      // Un hook que corta la conexión no afecta al canal.
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      server.off('error', reject);
      resolve();
    });
  });
  await chmod(path, 0o600);

  let closed = false;
  return {
    async close() {
      if (closed) return;
      closed = true;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(path, { force: true });
    },
    closeSync() {
      if (closed) return;
      closed = true;
      server.close();
      rmSync(path, { force: true });
    },
  };
}

/** Envía un mensaje y resuelve siempre: sin servidor, con error o pasado `timeoutMs`. */
export function sendChannelMessage(path: string, message: ChannelMessage, timeoutMs: number = CHANNEL_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    const done = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    socket.once('error', done);
    socket.once('connect', () => socket.end(`${JSON.stringify(message)}\n`));
    socket.once('close', done);
  });
}

/** Borra los sockets de servidores que ya no viven. Devuelve cuántos borró. */
export async function reapChannels(
  dir: string = DEFAULT_CHANNELS_DIR,
  isAlive: (pid: number) => boolean = processIsAlive,
): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let reaped = 0;
  for (const name of names) {
    const pid = Number(SOCKET_NAME.exec(name)?.[1]);
    if (!Number.isInteger(pid) || isAlive(pid)) continue;
    await rm(join(dir, name), { force: true });
    reaped++;
  }
  return reaped;
}
