#!/usr/bin/env node
import { echoTranscript } from './transcript-echo.js';

/** Hook PostToolUse: muestra en la terminal lo que dijo el usuario en `listen` y `ask`. */
async function main(): Promise<void> {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;

  let hookInput: unknown;
  try {
    hookInput = JSON.parse(input);
  } catch {
    return;
  }

  const output = echoTranscript(hookInput);
  if (output) process.stdout.write(JSON.stringify(output));
}

// Un fallo aquí nunca debe romper la conversación: salir en silencio.
main().catch(() => {});
