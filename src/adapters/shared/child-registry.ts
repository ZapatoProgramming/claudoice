import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { processIsAlive, runProcess } from './process.js';

export const DEFAULT_CHILDREN_DIR = join(homedir(), '.cache', 'claudoice', 'children');

export interface ChildRecord {
  readonly pid: number;
  /** Fragmentos que debe contener su línea de comando: evita matar a otro proceso que haya heredado el PID. */
  readonly signature: readonly string[];
}

/**
 * Registro en disco de procesos hijos costosos (whisper-server, kokoro-server). Si el servidor MCP muere sin poder detenerlos
 * (SIGKILL, cuelgue), su evento `exit` no llega; el siguiente arranque los encuentra huérfanos y los mata.
 */
export interface ChildRegistry {
  /** Anota un hijo de este proceso. Devuelve la función que lo borra del registro. */
  register(child: ChildRecord): Promise<() => Promise<void>>;
  /** Mata los hijos registrados cuyo proceso dueño ya no existe. Devuelve cuántos mató. */
  reapOrphans(): Promise<number>;
}

export interface ChildRegistryDeps {
  readonly ownerPid?: number;
  readonly isAlive?: (pid: number) => boolean;
  /** Línea de comando del proceso, o `undefined` si ya no existe. */
  readonly commandOf?: (pid: number) => Promise<string | undefined>;
  readonly kill?: (pid: number) => void;
}

interface StoredRecord extends ChildRecord {
  readonly ownerPid: number;
}

export function fileChildRegistry(dir: string = DEFAULT_CHILDREN_DIR, deps: ChildRegistryDeps = {}): ChildRegistry {
  const ownerPid = deps.ownerPid ?? process.pid;
  const isAlive = deps.isAlive ?? processIsAlive;
  const commandOf = deps.commandOf ?? commandLineOf;
  // Un huérfano no tiene clientes ni estado que guardar: SIGKILL libera la memoria en el acto.
  const kill = deps.kill ?? ((pid: number) => process.kill(pid, 'SIGKILL'));

  const isSameChild = async ({ pid, signature }: StoredRecord): Promise<boolean> => {
    if (!isAlive(pid)) return false;
    const command = await commandOf(pid);
    return command !== undefined && signature.every((part) => command.includes(part));
  };

  return {
    async register({ pid, signature }) {
      await mkdir(dir, { recursive: true });
      const path = join(dir, `${pid}.json`);
      // Escritura atómica: otro proceso que esté limpiando nunca lee un registro a medias.
      const temp = `${path}.${ownerPid}.tmp`;
      await writeFile(temp, JSON.stringify({ pid, ownerPid, signature } satisfies StoredRecord));
      await rename(temp, path);
      return () => rm(path, { force: true });
    },

    async reapOrphans() {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch {
        return 0;
      }

      let reaped = 0;
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const path = join(dir, name);
        const record = parseRecord(await readFile(path, 'utf8').catch(() => ''));
        if (record && isAlive(record.ownerPid)) continue;

        if (record && (await isSameChild(record))) {
          try {
            kill(record.pid);
            reaped++;
          } catch {
            // Terminó por su cuenta entre la comprobación y el kill.
          }
        }
        await rm(path, { force: true });
      }
      return reaped;
    },
  };
}

async function commandLineOf(pid: number): Promise<string | undefined> {
  try {
    const { stdout } = await runProcess('ps', ['-o', 'command=', '-p', String(pid)]);
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

function parseRecord(text: string): StoredRecord | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return null;
    const { pid, ownerPid, signature } = value as Record<string, unknown>;
    if (typeof pid !== 'number' || !Number.isInteger(pid) || typeof ownerPid !== 'number' || !Number.isInteger(ownerPid)) {
      return null;
    }
    // Sin firma cualquier proceso encajaría: no se mata nada.
    if (!Array.isArray(signature) || signature.length === 0 || !signature.every((part) => typeof part === 'string')) {
      return null;
    }
    return { pid, ownerPid, signature };
  } catch {
    return null;
  }
}
