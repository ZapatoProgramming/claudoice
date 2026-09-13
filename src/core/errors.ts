export type VoiceErrorCode =
  | 'INVALID_INPUT'
  | 'CONFIG_INVALID'
  | 'MODEL_MISSING'
  | 'MIC_UNAVAILABLE'
  | 'PROVIDER_FAILED'
  | 'PLAYBACK_FAILED'
  | 'ABORTED';

/** Único tipo de error que sale del núcleo. `message` está pensado para mostrarse al usuario. */
export class VoiceError extends Error {
  override readonly name = 'VoiceError';

  constructor(
    readonly code: VoiceErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

export function abortedError(cause?: unknown): VoiceError {
  return new VoiceError('ABORTED', 'Operación cancelada.', { cause });
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortedError(signal.reason);
}

/**
 * Ejecuta `task` y normaliza cualquier fallo a VoiceError:
 * conserva los VoiceError, convierte en ABORTED lo ocurrido tras cancelar y etiqueta el resto con `code`.
 */
export async function asVoiceError<T>(
  code: VoiceErrorCode,
  label: string,
  task: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await task();
  } catch (error) {
    if (error instanceof VoiceError) throw error;
    if (signal?.aborted) throw abortedError(error);
    throw new VoiceError(code, `${label}: ${messageOf(error)}`, { cause: error });
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
