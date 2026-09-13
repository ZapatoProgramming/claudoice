import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { throwIfAborted } from '../../core/errors.js';
import type { TextToSpeech } from '../../core/ports.js';
import { defineProvider, readEnv } from '../registry.js';
import { runProcess, type RunProcess } from '../shared/process.js';
import { withTempFile } from '../shared/temp-file.js';

export const macosSayConfigSchema = z.object({
  binary: z.string().min(1).default('say'),
  /** Lista de voces: say -v '?' */
  voice: z.string().min(1).default('Paulina'),
  /** Palabras por minuto. */
  rate: z.coerce.number().int().positive().optional(),
});

export type MacosSayConfig = z.infer<typeof macosSayConfigSchema>;

export interface MacosSayDeps {
  readonly run?: RunProcess;
  readonly readFile?: (path: string) => Promise<Uint8Array>;
}

/** TTS gratuito y offline con el comando `say` de macOS. */
export function macosSayTts(config: MacosSayConfig, deps: MacosSayDeps = {}): TextToSpeech {
  const run = deps.run ?? runProcess;
  const read = deps.readFile ?? readFile;

  return {
    id: 'macos-say',

    async synthesize(text, { signal } = {}) {
      throwIfAborted(signal);
      return withTempFile('speech.aiff', undefined, async (path) => {
        // El texto va por stdin (-f -) para que nunca se interprete como una opción.
        const args = ['-v', config.voice, '-o', path, '-f', '-'];
        if (config.rate) args.push('-r', String(config.rate));
        await run(config.binary, args, { signal, input: text });
        // fs.readFile devuelve un Buffer; el puerto promete un Uint8Array plano.
        return { data: new Uint8Array(await read(path)), mimeType: 'audio/aiff' };
      });
    },
  };
}

export const macosSay = defineProvider({
  kind: 'tts',
  id: 'macos-say',
  description: 'Voz del sistema de macOS (say). Gratis y offline.',
  configSchema: macosSayConfigSchema,
  fromEnv: (env) => ({
    binary: readEnv(env, 'SAY_BIN'),
    voice: readEnv(env, 'SAY_VOICE'),
    rate: readEnv(env, 'SAY_RATE'),
  }),
  create: (config) => macosSayTts(config),
});
