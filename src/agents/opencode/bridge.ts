import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import type { NativeVoice } from '../../core/native-conversation.js';
import type { StartResult } from '../../core/voice-session.js';

const owner = z.object({ label: z.string(), activeForMinutes: z.number() });
const paused = z.object({ status: z.literal('paused'), by: owner.optional() });
const spoken = z.union([z.object({ status: z.literal('ok') }), paused]);
const microphoneChoice = z.object({
  available: z.array(z.string()),
  last: z.string().optional(),
  lost: z.string().optional(),
});
const listenResult = z.union([
  z.object({ status: z.enum(['ok', 'exit']), text: z.string() }),
  z.object({ status: z.enum(['no_speech', 'input_paused']) }),
  microphoneChoice.extend({ status: z.literal('choose_microphone') }),
  paused,
]);
const startResult = z.union([
  z.object({ status: z.literal('started'), tookOverFrom: owner.optional(), chooseMicrophone: microphoneChoice.optional() }),
  z.object({ status: z.literal('busy'), owner }),
]);
const selectMicrophoneResult = z.union([
  z.object({ status: z.literal('ok'), microphone: z.string() }),
  z.object({ status: z.literal('not_found'), available: z.array(z.string()) }),
]);

export interface OpenCodeVoiceBridge extends NativeVoice {
  start(takeover?: boolean): Promise<StartResult>;
}

/** Un proceso privado por conversación nativa: no usa el MCP compartido del proyecto. */
export async function connectVoiceBridge(directory: string, nodeBinary = 'node', signal?: AbortSignal): Promise<OpenCodeVoiceBridge> {
  const client = new Client({ name: 'claudoice-opencode-tui', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: nodeBinary,
    args: [fileURLToPath(new URL('../../main.js', import.meta.url))],
    cwd: directory,
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      CLAUDOICE_AGENT: 'opencode',
      CLAUDOICE_PROJECT_DIR: directory,
    },
    stderr: 'pipe',
  });
  let stderr = '';
  const connecting = client.connect(transport, { timeout: 10_000, signal });
  transport.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-2_000); });
  try {
    await connecting;
  } catch (error) {
    await transport.close();
    throw new Error(`No se pudo iniciar Claudoice. ${stderr.trim() || String(error)}`, { cause: error });
  }

  async function call<T>(name: string, args: Record<string, unknown>, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
    const result = await client.callTool({ name, arguments: args }, undefined, {
      signal,
      timeout: name === 'set_input_mode' || name === 'end_voice' ? 3_000 : 900_000,
    });
    const text = (result.content as { type: string; text?: string }[])
      .filter((block) => block.type === 'text').map((block) => block.text ?? '').join('\n');
    if (result.isError) throw new Error(text);
    return schema.parse(JSON.parse(text));
  }

  return {
    start: (takeover = false) => call('start_voice', { takeover }, startResult),
    async setInputMode(mode) {
      await call('set_input_mode', { mode }, z.object({ status: z.literal('ok') }));
    },
    listen: ({ signal, maxSeconds } = {}) => call('listen', maxSeconds ? { maxSeconds } : {}, listenResult, signal),
    speak: ({ text, listenAfter, wait, signal }) => call('speak', { text, listenAfter, ...(wait ? { wait } : {}) }, spoken, signal),
    selectMicrophone: (name) => call('set_microphone', { name }, selectMicrophoneResult),
    async end() { await call('end_voice', {}, z.object({ status: z.literal('ended') })); },
    close: () => client.close(),
  };
}
