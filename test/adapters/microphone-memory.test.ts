import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileMicrophoneMemory } from '../../src/adapters/audio/microphone-memory.js';

let dir: string;
let path: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'claudoice-mic-'));
  path = join(dir, 'nested', 'microphone');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('fileMicrophoneMemory', () => {
  it('sin archivo no recuerda ninguno', () => {
    expect(fileMicrophoneMemory(path).load()).toBeUndefined();
  });

  it('guarda el nombre creando la carpeta si falta, y otra instancia lo lee', () => {
    fileMicrophoneMemory(path).save('Micrófono del MacBook Air');

    expect(readFileSync(path, 'utf8')).toBe('Micrófono del MacBook Air\n');
    expect(fileMicrophoneMemory(path).load()).toBe('Micrófono del MacBook Air');
  });

  it('un archivo vacío no recuerda ninguno', async () => {
    const file = join(dir, 'microphone');
    await writeFile(file, '  \n');

    expect(fileMicrophoneMemory(file).load()).toBeUndefined();
  });

  it('si no puede escribir, sigue sin memoria y sin lanzar', async () => {
    // La carpeta padre es un archivo: mkdir falla.
    const blocker = join(dir, 'archivo');
    await writeFile(blocker, '');
    const memory = fileMicrophoneMemory(join(blocker, 'microphone'));

    expect(() => memory.save('AirPods')).not.toThrow();
    expect(memory.load()).toBeUndefined();
  });
});
