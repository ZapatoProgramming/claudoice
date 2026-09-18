import { VoiceError } from '../../core/errors.js';
import type { TextToSpeech } from '../../core/ports.js';
import type { LocalServer } from './local-server.js';
import { replyErrorDetail, residentServer } from './resident-server.js';

export interface LocalServerTtsOptions {
  /** Id del puerto, p. ej. "kokoro". */
  readonly id: string;
  /** Nombre del servidor en los mensajes de error, p. ej. "kokoro-server". */
  readonly name: string;
  readonly launch: () => Promise<LocalServer>;
  readonly synthesisTimeoutMs: number;
  readonly fetch?: typeof fetch;
}

/**
 * TTS que delega en un servidor local de Python con el protocolo de scripts/local_tts_server.py:
 * `POST /synthesize {"text"}` → audio/wav, o `{"error"}`. El servidor vive entre frases (ver `residentServer`).
 */
export function localServerTts(options: LocalServerTtsOptions): TextToSpeech {
  const { name } = options;
  const server = residentServer({
    name,
    launch: options.launch,
    requestTimeoutMs: options.synthesisTimeoutMs,
    fetch: options.fetch,
  });

  return {
    id: options.id,
    warmUp: () => server.warmUp(),
    release: () => server.release(),

    async synthesize(text, { signal } = {}) {
      const reply = await server.request('/synthesize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
        signal,
      });
      if (!reply.ok) {
        throw new VoiceError('PROVIDER_FAILED', `${name} no pudo generar el audio: ${replyErrorDetail(reply)}`);
      }
      if (reply.data.byteLength === 0) throw new VoiceError('PROVIDER_FAILED', `${name} devolvió un audio vacío.`);
      return { data: reply.data, mimeType: 'audio/wav' };
    },
  };
}
