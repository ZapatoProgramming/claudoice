import { watch } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { TypedInput } from '../../core/ports.js';

/**
 * Adaptador de Claude Code: un mensaje escrito a mitad de turno queda en cola hasta que termina la tool en curso,
 * pero Claude Code lo anota en el transcript al enviarlo. Vigilar esa anotación permite cortar `listen` al momento.
 * Es un formato interno: si cambia, simplemente no se detecta nada y la escucha sigue como antes.
 */
export function queuedInput(transcriptPath: string): TypedInput {
  return {
    next(signal) {
      return new Promise<void>((resolve) => {
        if (signal.aborted) return;
        const name = basename(transcriptPath);
        // Se vigila la carpeta, no el archivo: así se ve también un transcript que aún no existe o que se recrea.
        let watcher: ReturnType<typeof watch>;
        try {
          watcher = watch(dirname(transcriptPath), { persistent: false, signal }, (_event, filename) => {
            // Algunas plataformas no dan el nombre: en ese caso se comprueba por si acaso.
            if (!filename || filename === name) schedule();
          });
        } catch {
          return;
        }
        // Sin vigilancia no hay detección: la escucha sigue sin cortarse.
        watcher.on('error', () => watcher.close());

        let offset: number | undefined;
        const decoder = new StringDecoder('utf8');
        let pending = '';
        let running = false;
        let dirty = false;

        /** Lee lo añadido desde la última vez. true si incluye un mensaje escrito. */
        async function check(): Promise<boolean> {
          const size = await sizeOf(transcriptPath);
          // Si aún no existía, lo que aparezca primero es historial, no un mensaje nuevo.
          if (offset === undefined || size === undefined || size < offset) {
            offset = size;
            pending = '';
            return false;
          }
          if (size === offset) return false;
          const chunk = await readRange(transcriptPath, offset, size);
          offset += chunk.length;
          const lines = (pending + decoder.write(chunk)).split('\n');
          pending = lines.pop() ?? '';
          return lines.some(isTypedMessage);
        }

        /** Los eventos llegan en ráfagas: una sola lectura a la vez, y otra al final si hubo cambios mientras tanto. */
        async function drain(): Promise<void> {
          running = true;
          try {
            do {
              dirty = false;
              if (await check().catch(() => false)) {
                watcher.close();
                resolve();
                return;
              }
            } while (dirty && !signal.aborted);
          } finally {
            running = false;
          }
        }

        function schedule(): void {
          if (signal.aborted) return;
          if (running) dirty = true;
          else void drain();
        }

        // Solo cuenta lo que se envíe desde ahora: lo anterior ya se entregó con otra tool.
        running = true;
        void sizeOf(transcriptPath).then((size) => {
          offset = size;
          running = false;
          if (dirty) schedule();
        });
      });
    },
  };
}

/** `{"type":"queue-operation","operation":"enqueue","content":"…"}` con texto del usuario, no avisos del sistema. */
export function isTypedMessage(line: string): boolean {
  if (!line.includes('"queue-operation"')) return false;
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return false;
  }
  if (typeof record !== 'object' || record === null) return false;
  const { type, operation, content } = record as Record<string, unknown>;
  // Las notificaciones de tareas en segundo plano también pasan por la cola, envueltas en etiquetas.
  return type === 'queue-operation' && operation === 'enqueue' &&
    typeof content === 'string' && content.trim() !== '' && !content.trimStart().startsWith('<');
}

async function sizeOf(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).size;
  } catch {
    return undefined;
  }
}

async function readRange(path: string, start: number, end: number): Promise<Buffer> {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(end - start);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}
