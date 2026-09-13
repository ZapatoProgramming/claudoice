import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import type { RunOptions, RunProcess } from '../../src/adapters/shared/process.js';
import { macosSayConfigSchema, macosSayTts } from '../../src/adapters/tts/macos-say.js';
import { runTtsContract } from '../../src/testing/contracts.js';

const AIFF = new Uint8Array([0x46, 0x4f, 0x52, 0x4d]);

function fakeSay() {
  const calls: { command: string; args: readonly string[]; options?: RunOptions }[] = [];
  const run: RunProcess = async (command, args, options) => {
    calls.push({ command, args, options });
    await writeFile(args[args.indexOf('-o') + 1]!, AIFF);
    return { stdout: '', stderr: '' };
  };
  return { run, calls };
}

describe('macosSayTts', () => {
  it('pasa el texto por stdin y devuelve el AIFF generado', async () => {
    const { run, calls } = fakeSay();
    const tts = macosSayTts({ binary: 'say', voice: 'Paulina' }, { run });

    const clip = await tts.synthesize('-no soy una opción');

    expect(clip).toEqual({ data: new Uint8Array(AIFF), mimeType: 'audio/aiff' });
    expect(calls[0]!.args).toEqual(['-v', 'Paulina', '-o', expect.stringMatching(/speech\.aiff$/), '-f', '-']);
    expect(calls[0]!.options?.input).toBe('-no soy una opción');
  });

  it('añade la velocidad si está configurada', async () => {
    const { run, calls } = fakeSay();
    await macosSayTts({ binary: 'say', voice: 'Mónica', rate: 210 }, { run }).synthesize('hola');
    expect(calls[0]!.args.slice(-2)).toEqual(['-r', '210']);
  });

  it('usa Paulina por defecto', () => {
    expect(macosSayConfigSchema.parse({})).toEqual({ binary: 'say', voice: 'Paulina' });
  });
});

runTtsContract({
  name: 'macos-say (proceso simulado)',
  create: () => macosSayTts({ binary: 'say', voice: 'Paulina' }, { run: fakeSay().run }),
});
