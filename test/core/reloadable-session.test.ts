import { describe, expect, it, vi } from 'vitest';
import type { AskResult } from '../../src/core/ask.js';
import { VoiceError } from '../../src/core/errors.js';
import type { ListenResult } from '../../src/core/listen.js';
import type { SelectMicrophoneResult } from '../../src/core/microphone.js';
import { createReloadableSession } from '../../src/core/reloadable-session.js';
import type { DisposableVoiceSession, InputMode, Spoken, StartResult } from '../../src/core/voice-session.js';

/** Sesión simulada: anota cada llamada con su nombre, y `listen` devuelve ese nombre. */
function fakeSession(name: string, log: string[]) {
  const session = {
    start: vi.fn(async (): Promise<StartResult> => {
      log.push(`${name}.start`);
      return { status: 'started' };
    }),
    end: vi.fn(async () => {
      log.push(`${name}.end`);
    }),
    setInputMode: vi.fn(async (mode: InputMode) => {
      log.push(`${name}.mode:${mode}`);
    }),
    listen: vi.fn(async (): Promise<ListenResult> => {
      log.push(`${name}.listen`);
      return { status: 'ok', text: name };
    }),
    speak: vi.fn(async (): Promise<Spoken> => {
      log.push(`${name}.speak`);
      return { status: 'ok' };
    }),
    ask: vi.fn(async (): Promise<AskResult> => ({ status: 'no_answer' })),
    selectMicrophone: vi.fn(async (microphone: string): Promise<SelectMicrophoneResult> => {
      log.push(`${name}.selectMicrophone ${microphone}`);
      return { status: 'ok', microphone };
    }),
    dispose: vi.fn(async () => {
      log.push(`${name}.dispose`);
    }),
    drained: vi.fn(async () => {}),
    step: vi.fn((text: string) => {
      log.push(`${name}.step ${text}`);
    }),
    interrupt: vi.fn(() => {
      log.push(`${name}.interrupt`);
    }),
  };
  return session satisfies DisposableVoiceSession;
}

function setup(options: { invalid?: VoiceError } = {}) {
  const log: string[] = [];
  const sessions: ReturnType<typeof fakeSession>[] = [];
  let edited = false;
  let invalid = options.invalid;
  const onBuildError = vi.fn();

  const reloadable = createReloadableSession({
    build: () => {
      if (invalid) throw invalid;
      const name = `s${sessions.length + 1}`;
      log.push(`build ${name}`);
      const session = fakeSession(name, log);
      sessions.push(session);
      return session;
    },
    changed: () => {
      const value = edited;
      edited = false;
      return value;
    },
    onBuildError,
  });

  return {
    reloadable,
    log,
    sessions,
    onBuildError,
    /** Simula que alguien editó el .env. */
    edit: (next?: { invalid?: VoiceError }) => {
      edited = true;
      invalid = next?.invalid;
    },
    fix: () => {
      invalid = undefined;
    },
  };
}

const invalidConfig = () => new VoiceError('CONFIG_INVALID', 'Falta ELEVENLABS_API_KEY');

describe('createReloadableSession', () => {
  it('compone la sesión al crearse y la mantiene mientras la configuración no cambie', async () => {
    const { reloadable, log } = setup();

    await reloadable.start();
    await expect(reloadable.listen()).resolves.toEqual({ status: 'ok', text: 's1' });
    await reloadable.end();
    await reloadable.start();

    expect(log).toEqual(['build s1', 's1.start', 's1.listen', 's1.end', 's1.start']);
  });

  it('si cambió la configuración, start compone otra y suelta la anterior antes de empezar', async () => {
    const { reloadable, log, edit } = setup();
    await reloadable.start();

    edit();
    await reloadable.start();

    expect(log).toEqual(['build s1', 's1.start', 'build s2', 's1.dispose', 's2.start']);
    await expect(reloadable.listen()).resolves.toEqual({ status: 'ok', text: 's2' });
  });

  it('step e interrupt llegan a la sesión actual', async () => {
    const { reloadable, log } = setup();
    await reloadable.start();

    reloadable.step('Mido Whisper');
    reloadable.interrupt();

    expect(log).toEqual(['build s1', 's1.start', 's1.step Mido Whisper', 's1.interrupt']);
  });

  it('al recomponer, suelta la sesión anterior cuando su cola termina de sonar', async () => {
    const { reloadable, log, sessions, edit } = setup();
    await reloadable.start();
    let drained!: () => void;
    sessions[0]!.drained.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          drained = resolve;
        }),
    );

    edit();
    const starting = reloadable.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).not.toContain('s1.dispose');

    drained();
    await starting;
    expect(log).toEqual(['build s1', 's1.start', 'build s2', 's1.dispose', 's2.start']);
  });

  it('solo recompone en start: el resto de operaciones sigue con la sesión actual', async () => {
    const { reloadable, log, edit } = setup();
    await reloadable.start();

    edit();
    await reloadable.speak({ text: 'hola' });

    expect(log).toEqual(['build s1', 's1.start', 's1.speak']);
  });

  it('no recompone con una operación en curso: lo deja para el siguiente start', async () => {
    const { reloadable, log, sessions, edit } = setup();
    await reloadable.start();
    let finish!: (result: ListenResult) => void;
    sessions[0].listen.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const pending = reloadable.listen();

    edit();
    await reloadable.start();
    expect(log).not.toContain('build s2');

    finish({ status: 'no_speech' });
    await pending;
    await reloadable.start();

    expect(log).toContain('build s2');
    expect(sessions[0].dispose).toHaveBeenCalledTimes(1);
  });

  it('dos start a la vez componen una sola sesión nueva y esperan a que se suelte la anterior', async () => {
    const { reloadable, log, sessions, edit } = setup();
    await reloadable.start();
    let disposed!: () => void;
    sessions[0].dispose.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          disposed = () => {
            log.push('s1.dispose');
            resolve();
          };
        }),
    );

    edit();
    const both = Promise.all([reloadable.start(), reloadable.start()]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(log).not.toContain('s2.start');

    disposed();
    await both;

    expect(sessions).toHaveLength(2);
    expect(log.slice(2)).toEqual(['build s2', 's1.dispose', 's2.start', 's2.start']);
  });

  it('pasa a la sesión nueva el modo de entrada que eligió el host', async () => {
    const { reloadable, log, edit } = setup();
    await reloadable.start();
    await reloadable.setInputMode('text');

    edit();
    await reloadable.start();

    // La anterior se suelta cuando su cola termina de sonar; siempre antes de que empiece la nueva.
    expect(log.slice(log.indexOf('build s2'))).toEqual(['build s2', 's2.mode:text', 's1.dispose', 's2.start']);
  });

  it('pasa a la sesión nueva el modo de entrada elegido al empezar', async () => {
    const { reloadable, log, sessions, edit } = setup();
    await reloadable.start({ input: 'text' });
    expect(sessions[0].start).toHaveBeenCalledWith({ input: 'text' });

    edit();
    await reloadable.start();

    expect(log.slice(log.indexOf('build s2'))).toEqual(['build s2', 's1.dispose', 's2.start']);
    expect(sessions[1].start).toHaveBeenCalledWith({ input: 'text' });
  });

  it('tras end, la sesión nueva no hereda el modo elegido al empezar', async () => {
    const { reloadable, sessions, edit } = setup();
    await reloadable.start({ input: 'text' });
    await reloadable.end();

    edit();
    await reloadable.start();

    expect(sessions[1].start).not.toHaveBeenCalledWith(expect.objectContaining({ input: 'text' }));
  });

  it('si otro chat tiene la voz, el modo pedido al empezar no se guarda', async () => {
    const { reloadable, log, sessions, edit } = setup();
    await reloadable.start();
    sessions[0].start.mockResolvedValueOnce({ status: 'busy', owner: { label: 'Otra sesión', activeForMinutes: 1 } });
    await reloadable.start({ input: 'text' });

    edit();
    await reloadable.start();

    expect(log.slice(log.indexOf('build s2'))).toEqual(['build s2', 's1.dispose', 's2.start']);
    expect(sessions[1].start).not.toHaveBeenCalledWith(expect.objectContaining({ input: 'text' }));
  });

  it('un fallo al soltar la sesión anterior no impide empezar la nueva', async () => {
    const { reloadable, sessions, edit } = setup();
    await reloadable.start();
    sessions[0].dispose.mockRejectedValueOnce(new Error('ya estaba cerrada'));

    edit();

    await expect(reloadable.start()).resolves.toEqual({ status: 'started' });
    expect(sessions[1].start).toHaveBeenCalled();
  });

  describe('con la configuración inválida', () => {
    it('al arrancar, cada operación devuelve el error y end no hace nada', async () => {
      const error = invalidConfig();
      const { reloadable, onBuildError } = setup({ invalid: error });

      await expect(reloadable.start()).rejects.toBe(error);
      await expect(reloadable.listen()).rejects.toBe(error);
      await expect(reloadable.speak({ text: 'hola' })).rejects.toBe(error);
      await expect(reloadable.end()).resolves.toBeUndefined();
      expect(onBuildError).toHaveBeenCalledWith(error);
    });

    it('start vuelve a intentarlo hasta que se corrige, aunque no se avise de otro cambio', async () => {
      const { reloadable, log, fix } = setup({ invalid: invalidConfig() });
      await expect(reloadable.start()).rejects.toMatchObject({ code: 'CONFIG_INVALID' });

      fix();

      await expect(reloadable.start()).resolves.toEqual({ status: 'started' });
      expect(log).toEqual(['build s1', 's1.start']);
    });

    it('tras editarla, start devuelve el error y conserva la sesión anterior sin soltarla', async () => {
      const error = invalidConfig();
      const { reloadable, log, sessions, edit, fix } = setup();
      await reloadable.start();

      edit({ invalid: error });
      await expect(reloadable.start()).rejects.toBe(error);
      expect(sessions[0].dispose).not.toHaveBeenCalled();

      fix();
      await reloadable.start();

      expect(log.slice(-3)).toEqual(['build s2', 's1.dispose', 's2.start']);
    });
  });
});
