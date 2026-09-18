import { writeFile } from 'node:fs/promises';
import { createClaudeConverseCommand } from '../dist/agents/claude-code/command.js';

await writeFile(new URL('../commands/converse.md', import.meta.url), createClaudeConverseCommand());
