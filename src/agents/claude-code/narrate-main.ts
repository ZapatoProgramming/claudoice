#!/usr/bin/env node
import { sendChannelMessage } from '../../adapters/channel/socket-channel.js';
import { readVoiceChannel } from '../../adapters/lock/file-lock.js';
import { narrationFor } from './narration.js';

/**
 * Entrada de los hooks PreToolUse (Bash, Agent) y UserPromptSubmit de Claude Code: envía el paso o la interrupción al
 * servidor que tiene la voz. Nunca se carga desde otros hosts.
 */
async function main(): Promise<void> {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;

  let hookInput: unknown;
  try {
    hookInput = JSON.parse(input);
  } catch {
    return;
  }

  const message = narrationFor(hookInput);
  if (!message) return;
  const channel = await readVoiceChannel();
  if (channel) await sendChannelMessage(channel, message);
}

// Nunca escribe en stdout (UserPromptSubmit lo añadiría a la conversación) ni falla: la herramienta sigue igual.
main().catch(() => {});
