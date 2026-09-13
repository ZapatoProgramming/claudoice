import { describe, expect, it } from 'vitest';
import { CUE_REVERB_MS, createCueGate, locateCue, noiseFloorDb } from '../../src/core/cue-gate.js';
import type { Cue } from '../../src/core/ports.js';
import { chunks, concat, roomNoise, tone, zeros } from '../helpers/pcm.js';

const RATE = 16_000;
const samples = (ms: number) => (RATE * ms) / 1000;
const floor = noiseFloorDb(roomNoise(300), RATE);
/** Tink simulado: agudo y más fuerte que la voz de los helpers. */
const tink = (ms = 200) => tone(ms, 20_000, 2_000);
const lengthOf = (parts: readonly Int16Array[]) => parts.reduce((total, part) => total + part.length, 0);
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Señal que no termina hasta llamar a `finish`, como afplay. */
function manualCue(durationMs?: number) {
  let finish!: () => void;
  let played = 0;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const cue: Cue = {
    play: async () => {
      played++;
      await done;
    },
    ...(durationMs === undefined ? {} : { durationMs: async () => durationMs }),
  };
  return { cue, finish, played: () => played };
}

describe('noiseFloorDb', () => {
  it('mide el ruido de fondo sin que un golpe aislado lo desplace', () => {
    const withClick = noiseFloorDb(concat(roomNoise(140), tone(20, 20_000), roomNoise(140)), RATE);
    expect(withClick).toBeGreaterThan(floor! - 1);
    expect(withClick).toBeLessThan(floor! + 1);
  });

  it('es undefined con silencio digital', () => {
    expect(noiseFloorDb(zeros(300), RATE)).toBeUndefined();
  });
});

describe('locateCue', () => {
  const options = { sampleRate: RATE, noiseFloorDb: floor, cueDurationMs: 200 };

  it('encuentra la señal y devuelve dónde acaba, incluida la resonancia', () => {
    const audio = concat(roomNoise(100), tink(), roomNoise(600));
    expect(locateCue(audio, options)).toEqual({ kind: 'found', end: samples(100 + 200 + CUE_REVERB_MS) });
  });

  it('lo que sigue sonando fuerte al acabar la duración es voz, no la señal', () => {
    const audio = concat(roomNoise(100), tone(1_000), roomNoise(200));
    expect(locateCue(audio, options)).toEqual({ kind: 'absent' });
  });

  it('sin nada por encima del ruido de fondo, la señal no se oye (auriculares)', () => {
    expect(locateCue(roomNoise(800), options)).toEqual({ kind: 'absent' });
  });

  it('pide más audio si aún no puede comprobar el final', () => {
    expect(locateCue(concat(roomNoise(100), tink()), options)).toEqual({ kind: 'pending' });
  });

  it('sin ruido de fondo medible no descarta nada', () => {
    const audio = concat(roomNoise(100), tink(), roomNoise(600));
    expect(locateCue(audio, { ...options, noiseFloorDb: undefined })).toEqual({ kind: 'absent' });
  });
});

describe('createCueGate', () => {
  it('deja pasar el audio de calibración y hace sonar la señal al completarlo', () => {
    const { cue, played } = manualCue(200);
    const gate = createCueGate({ cue, sampleRate: RATE, leadMs: 300 });
    const [first, second] = chunks(roomNoise(600), samples(200));

    expect(gate.push(first!)).toEqual([first]);
    expect(played()).toBe(0);
    expect(gate.push(second!)).toEqual([second]);
    expect(played()).toBe(1);
  });

  it('retiene el audio mientras suena y al terminar devuelve solo lo posterior a la señal', async () => {
    const { cue, finish } = manualCue(200);
    const gate = createCueGate({ cue, sampleRate: RATE, leadMs: 300 });
    gate.push(roomNoise(300));
    await flush();

    expect(gate.push(concat(roomNoise(100), tink()))).toEqual([]);
    finish();
    await flush();

    const released = gate.push(roomNoise(600));
    expect(lengthOf(released)).toBe(samples(100 + 200 + 600) - samples(100 + 200 + CUE_REVERB_MS));
    const live = roomNoise(50);
    expect(gate.push(live)).toEqual([live]);
  });

  it('si la señal no se oye, devuelve todo lo retenido', async () => {
    const { cue, finish } = manualCue(200);
    const gate = createCueGate({ cue, sampleRate: RATE, leadMs: 300 });
    gate.push(roomNoise(300));
    gate.push(roomNoise(400));
    finish();
    await flush();

    expect(lengthOf(gate.push(roomNoise(100)))).toBe(samples(500));
  });

  it('una señal que falla cuenta como terminada', async () => {
    const cue: Cue = {
      play: async () => {
        throw new Error('sin afplay');
      },
    };
    const gate = createCueGate({ cue, sampleRate: RATE, leadMs: 300 });
    gate.push(roomNoise(300));
    await flush();

    expect(lengthOf(gate.push(roomNoise(100)))).toBe(samples(100));
  });

  it('deja de retener audio si la señal no termina', () => {
    const { cue } = manualCue(200);
    const gate = createCueGate({ cue, sampleRate: RATE, leadMs: 300, maxWaitMs: 500 });
    gate.push(roomNoise(300));

    expect(gate.push(roomNoise(400))).toEqual([]);
    expect(lengthOf(gate.push(roomNoise(100)))).toBe(samples(500));
  });

  it('reproduce la señal con la signal de la escucha', () => {
    const signals: (AbortSignal | undefined)[] = [];
    const cue: Cue = {
      play: async ({ signal } = {}) => {
        signals.push(signal);
      },
    };
    const controller = new AbortController();

    createCueGate({ cue, sampleRate: RATE, leadMs: 0, signal: controller.signal }).push(roomNoise(10));

    expect(signals).toEqual([controller.signal]);
  });
});
