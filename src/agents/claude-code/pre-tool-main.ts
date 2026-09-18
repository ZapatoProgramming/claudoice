#!/usr/bin/env node
import { withTranscriptPath } from './transcript-path.js';

/** Entrada del hook PreToolUse de Claude Code. Nunca se carga desde otros hosts. */
async function main(): Promise<void> {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;

  let hookInput: unknown;
  try {
    hookInput = JSON.parse(input);
  } catch {
    return;
  }

  const output = withTranscriptPath(hookInput);
  if (output) process.stdout.write(JSON.stringify(output));
}

// Un fallo aquí nunca debe romper la conversación: sin salida, la tool recibe sus argumentos tal cual.
main().catch(() => {});
