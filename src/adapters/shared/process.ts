import { spawn } from 'node:child_process';
import { abortedError } from '../../core/errors.js';

export interface RunOptions {
  readonly signal?: AbortSignal;
  /** Se escribe en stdin y se cierra. Sin valor, stdin se ignora. */
  readonly input?: string | Uint8Array;
  /** Carpeta de trabajo del proceso. Por defecto, la del servidor. */
  readonly cwd?: string;
}

export interface RunResult {
  readonly stdout: string;
  readonly stderr: string;
}

export type RunProcess = (command: string, args: readonly string[], options?: RunOptions) => Promise<RunResult>;

export class ProcessFailedError extends Error {
  override readonly name = 'ProcessFailedError';

  constructor(
    readonly command: string,
    readonly exitCode: number | null,
    readonly stderr: string,
    readonly notFound = false,
  ) {
    super(
      notFound
        ? `No se encontró el ejecutable "${command}".`
        : `"${command}" terminó con código ${exitCode}: ${stderr.trim().slice(-500) || 'sin salida de error'}`,
    );
  }
}

/** `true` si existe un proceso con ese PID, aunque sea de otro usuario. */
export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: el proceso existe pero es de otro usuario.
    return (error as NodeJS.ErrnoException | undefined)?.code === 'EPERM';
  }
}

/**
 * Ejecuta un proceso capturando stdout/stderr. Nunca hereda stdio:
 * el stdout del servidor pertenece al protocolo MCP.
 */
export const runProcess: RunProcess = (command, args, { signal, input, cwd } = {}) =>
  new Promise<RunResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortedError(signal.reason));
      return;
    }

    const child = spawn(command, args, {
      cwd,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));

    const onAbort = () => child.kill('SIGTERM');
    signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (error: NodeJS.ErrnoException) => {
      signal?.removeEventListener('abort', onAbort);
      reject(error.code === 'ENOENT' ? new ProcessFailedError(command, null, '', true) : error);
    });

    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) {
        reject(abortedError(signal.reason));
        return;
      }
      const result = {
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      };
      if (code === 0) resolve(result);
      else reject(new ProcessFailedError(command, code, result.stderr));
    });

    if (input !== undefined && child.stdin) {
      child.stdin.on('error', () => {
        // EPIPE si el proceso muere antes de leer stdin: el código de salida ya informa del fallo.
      });
      child.stdin.end(input);
    }
  });
