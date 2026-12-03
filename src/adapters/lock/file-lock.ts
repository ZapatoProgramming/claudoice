import { randomUUID } from 'node:crypto';
import { readFileSync, unlinkSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { AcquireResult, LockOwner, SessionLock } from '../../core/ports.js';
import { processIsAlive } from '../shared/process.js';

export const DEFAULT_LOCK_PATH = join(homedir(), '.cache', 'claudoice', 'voice.lock');

export interface FileLockConfig {
  readonly path?: string;
  /** Nombre del chat que verán los demás. Por defecto, la carpeta actual. */
  readonly label?: string;
  /** Socket por el que los hooks del host le envían pasos e interrupciones; se anuncia con la reserva. */
  readonly channel?: string;
}

export interface FileLockDeps {
  readonly id?: string;
  readonly pid?: number;
  readonly now?: () => number;
  readonly isAlive?: (pid: number) => boolean;
}

export interface FileSessionLock extends SessionLock {
  /** Para `process.on('exit')`, donde no se puede esperar a promesas. */
  releaseSync(): void;
}

interface LockRecord extends LockOwner {
  readonly pid: number;
  readonly channel?: string;
}

interface LockFile {
  readonly exists: boolean;
  /** `null` si no existe o está corrupto. */
  readonly record: LockRecord | null;
}

const MAX_ATTEMPTS = 5;

/**
 * Reserva de voz entre procesos con un archivo JSON.
 * La creación es exclusiva (`wx`), el takeover es atómico (escritura temporal + rename)
 * y una reserva cuyo PID ya no existe se considera caducada.
 */
export function fileSessionLock(config: FileLockConfig = {}, deps: FileLockDeps = {}): FileSessionLock {
  const path = config.path ?? DEFAULT_LOCK_PATH;
  const label = config.label ?? basename(process.cwd());
  const id = deps.id ?? randomUUID();
  const pid = deps.pid ?? process.pid;
  const now = deps.now ?? Date.now;
  const isAlive = deps.isAlive ?? processIsAlive;

  const channel = config.channel ? { channel: config.channel } : {};
  const newRecord = (): string => JSON.stringify({ id, pid, label, since: now(), ...channel } satisfies LockRecord);

  const read = async (): Promise<LockFile> => {
    try {
      return { exists: true, record: parseRecord(await readFile(path, 'utf8')) };
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return { exists: false, record: null };
      throw error;
    }
  };

  const liveOther = (record: LockRecord | null): LockRecord | null =>
    record && record.id !== id && isAlive(record.pid) ? record : null;

  return {
    async acquire({ takeover = false } = {}): Promise<AcquireResult> {
      await mkdir(dirname(path), { recursive: true });

      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const { exists, record } = await read();
        if (record?.id === id) return { status: 'acquired' };

        const other = liveOther(record);
        if (other) {
          if (!takeover) return { status: 'busy', owner: toOwner(other) };
          const temp = `${path}.${id}.tmp`;
          await writeFile(temp, newRecord());
          await rename(temp, path);
          return { status: 'acquired', previous: toOwner(other) };
        }

        // Reserva caducada o corrupta: se borra y se compite por crearla.
        // Si dos procesos empatan, el perdedor lo detecta en su siguiente comprobación de isMine().
        if (exists) await rm(path, { force: true });
        try {
          await writeFile(path, newRecord(), { flag: 'wx' });
          return { status: 'acquired' };
        } catch (error) {
          if (!isErrno(error, 'EEXIST')) throw error;
        }
      }
      throw new Error('No se pudo reservar la voz: otro chat la está reservando a la vez. Inténtalo de nuevo.');
    },

    async release() {
      const { record } = await read();
      if (record?.id === id) await rm(path, { force: true });
    },

    async owner() {
      const { record } = await read();
      if (!record) return null;
      return record.id === id || isAlive(record.pid) ? toOwner(record) : null;
    },

    async isMine() {
      return (await read()).record?.id === id;
    },

    releaseSync() {
      try {
        if (parseRecord(readFileSync(path, 'utf8'))?.id === id) unlinkSync(path);
      } catch {
        // Sin reserva que liberar.
      }
    },
  };
}

/** El socket que anuncia quien tiene la voz, si vive y lo anuncia. Lo usan los hooks, que no tienen reserva propia. */
export async function readVoiceChannel(
  path: string = DEFAULT_LOCK_PATH,
  isAlive: (pid: number) => boolean = processIsAlive,
): Promise<string | undefined> {
  try {
    const record = parseRecord(await readFile(path, 'utf8'));
    return record?.channel && isAlive(record.pid) ? record.channel : undefined;
  } catch {
    return undefined;
  }
}

function parseRecord(text: string): LockRecord | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return null;
    const { id, pid, label, since, channel } = value as Record<string, unknown>;
    if (typeof id !== 'string' || typeof pid !== 'number' || typeof label !== 'string' || typeof since !== 'number') {
      return null;
    }
    // Una reserva de una versión anterior no anuncia canal: sigue siendo válida.
    return typeof channel === 'string' && channel !== '' ? { id, pid, label, since, channel } : { id, pid, label, since };
  } catch {
    return null;
  }
}

function toOwner({ id, label, since }: LockRecord): LockOwner {
  return { id, label, since };
}

function isErrno(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === code;
}
