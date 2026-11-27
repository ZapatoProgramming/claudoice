import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { builtinProviders } from '../../src/adapters/builtin.js';
import { createRegistry, defineProvider, readEnv, unavailablePort } from '../../src/adapters/registry.js';
import { encodeWav } from '../../src/core/wav.js';
import { VoiceError } from '../../src/core/errors.js';

const echoStt = defineProvider({
  kind: 'stt',
  id: 'echo',
  description: 'test',
  configSchema: z.object({ reply: z.string({ error: 'Falta ECHO_REPLY' }).min(1, 'Falta ECHO_REPLY') }),
  fromEnv: (env) => ({ reply: readEnv(env, 'ECHO_REPLY') }),
  create: (config) => ({ id: 'echo', transcribe: async () => config.reply }),
});

const silentTts = defineProvider({
  kind: 'tts',
  id: 'silent',
  description: 'test',
  configSchema: z.object({}),
  fromEnv: () => ({}),
  create: () => ({ id: 'silent', synthesize: async () => ({ data: new Uint8Array([0]), mimeType: 'audio/wav' }) }),
});

describe('createRegistry', () => {
  const registry = createRegistry([echoStt, silentTts]);

  it('construye el puerto con la configuración validada del entorno', async () => {
    const stt = registry.resolve('stt', 'echo', { ECHO_REPLY: 'hola' });
    await expect(stt.transcribe(encodeWav(new Int16Array(10)))).resolves.toBe('hola');
  });

  it('lista proveedores por tipo', () => {
    expect(registry.list('stt').map((p) => p.id)).toEqual(['echo']);
    expect(registry.list('tts').map((p) => p.id)).toEqual(['silent']);
  });

  it('falla con CONFIG_INVALID y la lista de disponibles ante un id desconocido', () => {
    expect(() => registry.resolve('stt', 'nope', {})).toThrow(
      expect.objectContaining({ code: 'CONFIG_INVALID', message: expect.stringContaining('Disponibles: echo') }),
    );
  });

  it('no confunde proveedores de distinto tipo con el mismo id', () => {
    expect(() => registry.resolve('tts', 'echo', {})).toThrow(VoiceError);
  });

  it('falla con CONFIG_INVALID y el mensaje del esquema si la configuración es inválida', () => {
    expect(() => registry.resolve('stt', 'echo', { ECHO_REPLY: '  ' })).toThrow(
      expect.objectContaining({ code: 'CONFIG_INVALID', message: expect.stringContaining('Falta ECHO_REPLY') }),
    );
  });

  it('rechaza proveedores duplicados', () => {
    expect(() => createRegistry([echoStt, echoStt])).toThrow(/duplicado/);
  });
});

describe('readEnv', () => {
  it('trata vacíos y espacios como ausentes', () => {
    expect(readEnv({ A: '', B: '   ', C: ' x ' }, 'A')).toBeUndefined();
    expect(readEnv({ B: '   ' }, 'B')).toBeUndefined();
    expect(readEnv({ C: ' x ' }, 'C')).toBe('x');
  });
});

describe('unavailablePort', () => {
  const error = new VoiceError('CONFIG_INVALID', 'Falta ELEVENLABS_API_KEY');

  it('crea un STT que falla al usarse', async () => {
    const stt = unavailablePort('stt', 'whisper-cpp', error);
    expect(stt.id).toBe('whisper-cpp');
    await expect(stt.transcribe(encodeWav(new Int16Array(1)))).rejects.toBe(error);
  });

  it('crea un TTS que falla al usarse', async () => {
    const tts = unavailablePort('tts', 'elevenlabs', error);
    await expect(tts.synthesize('hola')).rejects.toBe(error);
  });
});

describe('builtinProviders', () => {
  it('incluye whisper-cpp como STT y elevenlabs, macos-say, kokoro y f5tts como TTS', () => {
    const registry = createRegistry(builtinProviders);
    expect(registry.list('stt').map((p) => p.id)).toEqual(['whisper-cpp']);
    expect(registry.list('tts').map((p) => p.id)).toEqual(['elevenlabs', 'macos-say', 'kokoro', 'f5tts', 'qwen3tts']);
  });
});
