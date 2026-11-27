import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MACOS_TINK } from '../src/adapters/audio/afplay-player.js';
import { createDotEnv, parseAppConfig } from '../src/config.js';

describe('createDotEnv', () => {
  let dir: string;
  let path: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'claudoice-env-'));
    path = join(dir, '.env');
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('aplica el .env sin pisar lo que ya tenía el entorno', async () => {
    await writeFile(path, 'CLAUDOICE_TTS=kokoro\nCLAUDOICE_LANGUAGE=en\n');
    const env: Record<string, string | undefined> = { CLAUDOICE_LANGUAGE: 'es' };

    expect(createDotEnv(path, env).refresh()).toBe(true);

    expect(env).toEqual({ CLAUDOICE_LANGUAGE: 'es', CLAUDOICE_TTS: 'kokoro' });
  });

  it('solo dice que cambió cuando cambia el archivo', async () => {
    await writeFile(path, 'CLAUDOICE_TTS=kokoro\n');
    const dotEnv = createDotEnv(path, {});
    dotEnv.refresh();

    expect(dotEnv.refresh()).toBe(false);
    await writeFile(path, 'CLAUDOICE_TTS=macos-say\n');
    expect(dotEnv.refresh()).toBe(true);
  });

  it('al releerlo quita lo que ya no está, y lo del entorno sigue mandando', async () => {
    await writeFile(path, 'CLAUDOICE_TTS=kokoro\nKOKORO_VOICE=em_santa\nCLAUDOICE_LANGUAGE=en\n');
    const env: Record<string, string | undefined> = { CLAUDOICE_LANGUAGE: 'es' };
    const dotEnv = createDotEnv(path, env);
    dotEnv.refresh();

    await writeFile(path, 'CLAUDOICE_TTS=elevenlabs\nELEVENLABS_API_KEY=clave\nCLAUDOICE_LANGUAGE=en\n');
    dotEnv.refresh();

    expect(env).toEqual({ CLAUDOICE_LANGUAGE: 'es', CLAUDOICE_TTS: 'elevenlabs', ELEVENLABS_API_KEY: 'clave' });
  });

  it('sin .env no aplica nada, y lo aplica en cuanto aparece', async () => {
    const env: Record<string, string | undefined> = {};
    const dotEnv = createDotEnv(path, env);

    dotEnv.refresh();
    expect(dotEnv.refresh()).toBe(false);
    expect(env).toEqual({});

    await writeFile(path, 'CLAUDOICE_TTS=kokoro\n');
    expect(dotEnv.refresh()).toBe(true);
    expect(env).toEqual({ CLAUDOICE_TTS: 'kokoro' });
  });

  it('si se borra el .env, quita lo que había puesto', async () => {
    await writeFile(path, 'CLAUDOICE_TTS=kokoro\n');
    const env: Record<string, string | undefined> = {};
    const dotEnv = createDotEnv(path, env);
    dotEnv.refresh();

    await rm(path);

    expect(dotEnv.refresh()).toBe(true);
    expect(env).toEqual({});
  });
});

describe('parseAppConfig', () => {
  it('usa Whisper, ElevenLabs, español, 2 s de silencio y pregunta el micrófono por defecto', () => {
    expect(parseAppConfig({})).toEqual({
      stt: 'whisper-cpp',
      tts: 'elevenlabs',
      language: 'es',
      silenceMs: 2_000,
      micDevice: 'ask',
      cueSound: MACOS_TINK,
      keepWarmMs: 5 * 60_000,
    });
  });

  it('lee el margen de modelo cargado en minutos; 0 lo descarga al momento', () => {
    expect(parseAppConfig({ CLAUDOICE_KEEP_WARM_MINUTES: '0' }).keepWarmMs).toBe(0);
    expect(parseAppConfig({ CLAUDOICE_KEEP_WARM_MINUTES: '1.5' }).keepWarmMs).toBe(90_000);
    expect(() => parseAppConfig({ CLAUDOICE_KEEP_WARM_MINUTES: '-1' })).toThrow(
      expect.objectContaining({ code: 'CONFIG_INVALID', message: expect.stringContaining('CLAUDOICE_KEEP_WARM_MINUTES') }),
    );
  });

  it('lee proveedores y ajustes del entorno', () => {
    const config = parseAppConfig({
      CLAUDOICE_TTS: 'macos-say',
      CLAUDOICE_SILENCE_MS: '1500',
      CLAUDOICE_MIC_DEVICE: ':1',
      CLAUDOICE_CUE: 'none',
    });
    expect(config).toMatchObject({ tts: 'macos-say', silenceMs: 1_500, micDevice: ':1', cueSound: null });
  });

  it('un CLAUDOICE_MIC_DEVICE vacío equivale a preguntar el micrófono', () => {
    expect(parseAppConfig({ CLAUDOICE_MIC_DEVICE: '' }).micDevice).toBe('ask');
    expect(parseAppConfig({ CLAUDOICE_MIC_DEVICE: ':default' }).micDevice).toBe(':default');
  });

  it('ignora variables vacías', () => {
    expect(parseAppConfig({ CLAUDOICE_STT: '', CLAUDOICE_SILENCE_MS: ' ' }).silenceMs).toBe(2_000);
  });

  it('rechaza un silencio fuera de rango con un mensaje que nombra la variable', () => {
    expect(() => parseAppConfig({ CLAUDOICE_SILENCE_MS: '50' })).toThrow(
      expect.objectContaining({ code: 'CONFIG_INVALID', message: expect.stringContaining('CLAUDOICE_SILENCE_MS') }),
    );
  });
});
