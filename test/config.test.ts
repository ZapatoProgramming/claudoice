import { describe, expect, it } from 'vitest';
import { MACOS_TINK } from '../src/adapters/audio/afplay-player.js';
import { parseAppConfig } from '../src/config.js';

describe('parseAppConfig', () => {
  it('usa Whisper, ElevenLabs, español y 2 s de silencio por defecto', () => {
    expect(parseAppConfig({})).toEqual({
      stt: 'whisper-cpp',
      tts: 'elevenlabs',
      language: 'es',
      silenceMs: 2_000,
      micDevice: ':default',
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

  it('ignora variables vacías', () => {
    expect(parseAppConfig({ CLAUDOICE_STT: '', CLAUDOICE_SILENCE_MS: ' ' }).silenceMs).toBe(2_000);
  });

  it('rechaza un silencio fuera de rango con un mensaje que nombra la variable', () => {
    expect(() => parseAppConfig({ CLAUDOICE_SILENCE_MS: '50' })).toThrow(
      expect.objectContaining({ code: 'CONFIG_INVALID', message: expect.stringContaining('CLAUDOICE_SILENCE_MS') }),
    );
  });
});
