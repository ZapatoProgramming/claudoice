import { ElevenLabsError } from '@elevenlabs/elevenlabs-js';
import { describe, expect, it } from 'vitest';
import {
  elevenLabsConfigSchema,
  elevenLabsTts,
  type ElevenLabsConfig,
  type ElevenLabsSpeechClient,
} from '../../src/adapters/tts/elevenlabs.js';
import { runTtsContract } from '../../src/testing/contracts.js';

const config: ElevenLabsConfig = {
  apiKey: 'test-key',
  voiceId: 'JBFqnCBsd6RMkjVDRZzb',
  modelId: 'eleven_multilingual_v2',
  outputFormat: 'mp3_44100_128',
};

const streamOf = (...parts: number[][]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(new Uint8Array(part));
      controller.close();
    },
  });

function fakeClient(result: () => ReadableStream<Uint8Array> | Error = () => streamOf([1, 2], [3])) {
  const calls: Parameters<ElevenLabsSpeechClient['textToSpeech']['convert']>[] = [];
  const client: ElevenLabsSpeechClient = {
    textToSpeech: {
      async convert(...args) {
        calls.push(args);
        const outcome = result();
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
    },
  };
  return { client, calls };
}

describe('elevenLabsTts', () => {
  it('pide la voz y modelo configurados y concatena el stream en un mp3', async () => {
    const { client, calls } = fakeClient();
    const controller = new AbortController();

    const clip = await elevenLabsTts(config, { client }).synthesize('Hola', { signal: controller.signal });

    expect(clip).toEqual({ data: new Uint8Array([1, 2, 3]), mimeType: 'audio/mpeg' });
    expect(calls[0]).toEqual([
      'JBFqnCBsd6RMkjVDRZzb',
      { text: 'Hola', modelId: 'eleven_multilingual_v2', outputFormat: 'mp3_44100_128' },
      { abortSignal: controller.signal },
    ]);
  });

  it('traduce un 401 a CONFIG_INVALID', async () => {
    const { client } = fakeClient(() => new ElevenLabsError({ statusCode: 401, body: { detail: 'invalid_api_key' } }));
    await expect(elevenLabsTts(config, { client }).synthesize('hola')).rejects.toMatchObject({
      code: 'CONFIG_INVALID',
      message: expect.stringContaining('ELEVENLABS_API_KEY'),
    });
  });

  it('traduce la cuota agotada a un mensaje claro', async () => {
    const { client } = fakeClient(
      () => new ElevenLabsError({ statusCode: 401, body: { detail: { status: 'quota_exceeded' } } }),
    );
    await expect(elevenLabsTts(config, { client }).synthesize('hola')).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
      message: expect.stringContaining('cuota'),
    });
  });

  it('rechaza un audio vacío', async () => {
    const { client } = fakeClient(() => streamOf());
    await expect(elevenLabsTts(config, { client }).synthesize('hola')).rejects.toMatchObject({
      code: 'PROVIDER_FAILED',
    });
  });
});

describe('elevenLabsConfigSchema', () => {
  it('exige la API key con un mensaje que nombra la variable', () => {
    const result = elevenLabsConfigSchema.safeParse({});
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain('ELEVENLABS_API_KEY');
  });

  it('aplica la voz, el modelo y el formato por defecto', () => {
    expect(elevenLabsConfigSchema.parse({ apiKey: 'k' })).toEqual({ ...config, apiKey: 'k' });
  });

  it('solo acepta formatos mp3', () => {
    expect(elevenLabsConfigSchema.safeParse({ apiKey: 'k', outputFormat: 'pcm_16000' }).success).toBe(false);
  });
});

runTtsContract({
  name: 'elevenlabs (cliente simulado)',
  create: () => elevenLabsTts(config, { client: fakeClient().client }),
});
