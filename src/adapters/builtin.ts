import type { ProviderDefinition } from './registry.js';
import { whisperCpp } from './stt/whisper-cpp.js';
import { elevenLabs } from './tts/elevenlabs.js';
import { f5tts } from './tts/f5tts.js';
import { kokoro } from './tts/kokoro.js';
import { macosSay } from './tts/macos-say.js';
import { qwen3tts } from './tts/qwen3tts.js';

/** Proveedores incluidos. Para añadir uno: créalo con defineProvider() y agrégalo aquí. */
export const builtinProviders: readonly ProviderDefinition[] = [whisperCpp, elevenLabs, macosSay, kokoro, f5tts, qwen3tts];
