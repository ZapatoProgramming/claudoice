import type { AcquireResult, LockOwner, SessionLock } from './ports.js';

export interface MemoryLockHub {
  /** Un lock por "chat"; todos los creados desde el mismo hub compiten por la misma voz. */
  lockFor(label: string): SessionLock;
}

/**
 * Reserva de voz en memoria. Útil en tests y cuando la librería se usa en un solo proceso;
 * entre chats reales se usa el adaptador de archivo.
 */
export function createMemoryLockHub(now: () => number = Date.now): MemoryLockHub {
  let current: LockOwner | null = null;
  let counter = 0;

  return {
    lockFor(label) {
      const id = `memory-${++counter}`;
      const isMine = () => current?.id === id;

      return {
        async acquire({ takeover = false } = {}): Promise<AcquireResult> {
          if (isMine()) return { status: 'acquired' };
          if (current && !takeover) return { status: 'busy', owner: current };
          const previous = current;
          current = { id, label, since: now() };
          return previous ? { status: 'acquired', previous } : { status: 'acquired' };
        },
        async release() {
          if (isMine()) current = null;
        },
        async owner() {
          return current;
        },
        async isMine() {
          return isMine();
        },
      };
    },
  };
}
