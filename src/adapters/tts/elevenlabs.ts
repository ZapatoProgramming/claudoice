import { ElevenLabsClient, ElevenLabsError } from '@elevenlabs/elevenlabs-js';
import { z } from 'zod';
import { VoiceError, throwIfAborted } from '../../core/errors.js';
import type { TextToSpeech } from '../../core/ports.js';
import { defineProvider, readEnv } from '../registry.js';

export const elevenLabsConfigSchema = z.object({
  apiKey: z.string({ error: 'Falta ELEVENLABS_API_KEY' }).min(1, 'Falta ELEVENLABS_API_KEY'),
  voiceId: z.string().min(1).default('JBFqnCBsd6RMkjVDRZzb'),
  modelId: z.string().min(1).default('eleven_multilingual_v2'),
  outputFormat: z
    .string()
    .regex(/^mp3_\d+_\d+$/, 'ELEVENLABS_OUTPUT_FORMAT debe ser mp3_<hz>_<kbps>, p. ej. mp3_44100_128')
    .default('mp3_44100_128'),
});

export type ElevenLabsConfig = z.infer<typeof elevenLabsConfigSchema>;

/** Lo único que el adaptador usa del SDK; permite inyectar un cliente falso en tests. */
export interface ElevenLabsSpeechClient {
  readonly textToSpeech: {
    convert(
      voiceId: string,
      request: { text: string; modelId?: string; outputFormat?: string },
      options?: { abortSignal?: AbortSignal },
    ): PromiseLike<ReadableStream<Uint8Array>>;
  };
}

export interface ElevenLabsDeps {
  readonly client?: ElevenLabsSpeechClient;
}

/** TTS con ElevenLabs. Devuelve el mp3 completo; el reproductor decide cómo sonarlo. */
export function elevenLabsTts(config: ElevenLabsConfig, deps: ElevenLabsDeps = {}): TextToSpeech {
  const client = deps.client ?? new ElevenLabsClient({ apiKey: config.apiKey });

  return {
    id: 'elevenlabs',

    async synthesize(text, { signal } = {}) {
      throwIfAborted(signal);
      try {
        const stream = await client.textToSpeech.convert(
          config.voiceId,
          { text, modelId: config.modelId, outputFormat: config.outputFormat },
          { abortSignal: signal },
        );
        const data = await readAll(stream);
        if (data.byteLength === 0) throw new VoiceError('PROVIDER_FAILED', 'ElevenLabs devolvió un audio vacío.');
        return { data, mimeType: 'audio/mpeg' };
      } catch (error) {
        throw toVoiceError(error);
      }
    },
  };
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.byteLength;
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function toVoiceError(error: unknown): unknown {
  if (!(error instanceof ElevenLabsError)) return error;

  const body = JSON.stringify(error.body ?? '');
  if (/quota/i.test(body) || error.statusCode === 429) {
    return new VoiceError('PROVIDER_FAILED', 'ElevenLabs: cuota o límite de uso alcanzado.', { cause: error });
  }
  if (error.statusCode === 401) {
    return new VoiceError('CONFIG_INVALID', 'ElevenLabs rechazó la API key. Revisa ELEVENLABS_API_KEY.', {
      cause: error,
    });
  }
  return new VoiceError(
    'PROVIDER_FAILED',
    `ElevenLabs respondió ${error.statusCode ?? 'sin código'}: ${error.message}`,
    { cause: error },
  );
}

export const elevenLabs = defineProvider({
  kind: 'tts',
  id: 'elevenlabs',
  description: 'Voces de ElevenLabs (requiere ELEVENLABS_API_KEY).',
  configSchema: elevenLabsConfigSchema,
  fromEnv: (env) => ({
    apiKey: readEnv(env, 'ELEVENLABS_API_KEY'),
    voiceId: readEnv(env, 'ELEVENLABS_VOICE_ID'),
    modelId: readEnv(env, 'ELEVENLABS_MODEL_ID'),
    outputFormat: readEnv(env, 'ELEVENLABS_OUTPUT_FORMAT'),
  }),
  create: (config) => elevenLabsTts(config),
});
