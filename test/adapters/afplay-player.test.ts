import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MACOS_TINK, afplayCue, afplayPlayer } from '../../src/adapters/audio/afplay-player.js';
import type { RunProcess } from '../../src/adapters/shared/process.js';

function fakeAfplay() {
  const calls: { command: string; path: string; existed: boolean; contents?: Buffer }[] = [];
  const run: RunProcess = async (command, args) => {
    const path = args[0]!;
    const existed = existsSync(path);
    calls.push({ command, path, existed, contents: existed ? readFileSync(path) : undefined });
    return { stdout: '', stderr: '' };
  };
  return { run, calls };
}

describe('afplayPlayer', () => {
  it('reproduce un archivo temporal con la extensión del mimeType y lo borra después', async () => {
    const { run, calls } = fakeAfplay();
    const data = new Uint8Array([9, 8, 7]);

    await afplayPlayer({}, { run }).play({ data, mimeType: 'audio/mpeg' });

    expect(calls[0]!.command).toBe('afplay');
    expect(calls[0]!.path).toMatch(/clip\.mp3$/);
    expect(calls[0]!.existed).toBe(true);
    expect(new Uint8Array(calls[0]!.contents!)).toEqual(data);
    expect(existsSync(calls[0]!.path)).toBe(false);
  });

  it('lanza ABORTED sin reproducir si ya se canceló', async () => {
    const { run, calls } = fakeAfplay();
    const controller = new AbortController();
    controller.abort();

    await expect(
      afplayPlayer({}, { run }).play({ data: new Uint8Array([1]), mimeType: 'audio/wav' }, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
    expect(calls).toHaveLength(0);
  });
});

describe('afplayCue', () => {
  it('reproduce Tink por defecto', async () => {
    const { run, calls } = fakeAfplay();
    await afplayCue(undefined, {}, { run }).play();
    expect(calls[0]!.path).toBe(MACOS_TINK);
  });

  it('lee la duración del sonido con afinfo una sola vez', async () => {
    const commands: string[] = [];
    const run: RunProcess = async (command) => {
      commands.push(command);
      return { stdout: 'File type ID:   AIFF\nestimated duration: 0.564104 sec\n', stderr: '' };
    };
    const cue = afplayCue(undefined, {}, { run });

    await expect(cue.durationMs!()).resolves.toBe(564);
    await expect(cue.durationMs!()).resolves.toBe(564);
    expect(commands).toEqual(['afinfo']);
  });

  it('sin afinfo, la duración queda desconocida', async () => {
    const run: RunProcess = async () => {
      throw new Error('afinfo no disponible');
    };
    await expect(afplayCue(undefined, {}, { run }).durationMs!()).resolves.toBeUndefined();
  });
});
