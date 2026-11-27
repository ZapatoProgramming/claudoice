# Escribir un adaptador

Cambiar el STT o el TTS de Claudoice es implementar **una interfaz** en **un archivo**. El resto (detección de silencio, filtrado de transcripciones, frases de salida, cancelación, errores, servidor MCP y comando de conversación) se reutiliza tal cual.

Hay dos caminos:

- **A. Dentro del repo**: el proveedor queda disponible para todos con `CLAUDOICE_STT=<id>`.
- **B. Sin fork**: importas Claudoice como librería y montas el servidor con tus adaptadores.

## Reglas que todo adaptador cumple

1. **Solo traduce formatos.** Nada de VAD, reintentos de negocio ni filtrado de texto: eso vive en `core/`.
2. **Respeta `signal`.** Llama a `throwIfAborted(signal)` al empezar y pásalo a tu `fetch`, SDK o proceso.
3. **Lanza `VoiceError` con mensajes accionables** ("Falta X_API_KEY", "Instálalo con brew install …"). Los errores genéricos se etiquetan automáticamente como `PROVIDER_FAILED`.
4. **Nunca escribas en stdout** ni heredes stdio en procesos hijos: stdout es el canal MCP. Usa `runProcess` y `withTempFile` de `adapters/shared`.
5. **Configuración con zod y prefijo propio** (`MIPROVEEDOR_*`), leída con `readEnv`.
6. **Pasa el test de contrato** (`runSttContract` / `runTtsContract`).

## Contratos

```ts
/** Opcional: para proveedores con algo costoso que mantener vivo (un modelo cargado, un proceso residente). */
interface VoiceResource {
  warmUp?(): Promise<void>;   // se llama en start_voice, sin esperar
  release?(): Promise<void>;  // se llama al perder la voz o tras un margen desde end_voice
}

interface SpeechToText extends VoiceResource {
  readonly id: string;
  /** Recibe WAV PCM16 mono 16 kHz; devuelve el texto crudo. */
  transcribe(clip: AudioClip, options?: { signal?: AbortSignal; language?: string }): Promise<string>;
}

interface TextToSpeech extends VoiceResource {
  readonly id: string;
  synthesize(text: string, options?: { signal?: AbortSignal }): Promise<AudioClip>;
}

interface AudioClip {
  data: Uint8Array;
  mimeType: string; // 'audio/mpeg', 'audio/wav', 'audio/aiff'…
}
```

Si tu proveedor carga algo costoso, implementa `warmUp` y `release`: ambos idempotentes, y `transcribe`/`synthesize` deben funcionar aunque nadie haya llamado a `warmUp`. Referencia: `src/adapters/stt/whisper-cpp.ts`, que mantiene un `whisper-server` con el modelo cargado mientras la voz está activa. Si montas el servidor como librería (camino B), pásalos en `createVoiceServer({ resources: [stt, tts] })`.

`afplayPlayer` reproduce mp3, wav, aiff, m4a, aac y flac. Si tu TTS devuelve otro formato, conviértelo en el adaptador o aporta tu propio `AudioPlayer`.

## A. Añadir un proveedor al repo

### 1. Crea el archivo

`src/adapters/stt/mi-stt.ts` (esqueleto para una API HTTP; ajusta URL, campos y respuesta a tu proveedor):

```ts
import { z } from 'zod';
import { VoiceError, throwIfAborted } from '../../core/errors.js';
import type { SpeechToText } from '../../core/ports.js';
import { defineProvider, readEnv } from '../registry.js';

export const miSttConfigSchema = z.object({
  apiKey: z.string({ error: 'Falta MISTT_API_KEY' }).min(1, 'Falta MISTT_API_KEY'),
  model: z.string().default('modelo-por-defecto'),
});

export type MiSttConfig = z.infer<typeof miSttConfigSchema>;

export function miStt(config: MiSttConfig, deps: { fetch?: typeof fetch } = {}): SpeechToText {
  const doFetch = deps.fetch ?? fetch;

  return {
    id: 'mi-stt',
    async transcribe(clip, { signal, language } = {}) {
      throwIfAborted(signal);

      const form = new FormData();
      form.append('file', new Blob([clip.data], { type: clip.mimeType }), 'audio.wav');
      form.append('model', config.model);
      if (language) form.append('language', language);

      const response = await doFetch('https://api.example.com/v1/transcribe', {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.apiKey}` },
        body: form,
        signal,
      });
      if (response.status === 401) {
        throw new VoiceError('CONFIG_INVALID', 'mi-stt rechazó la API key. Revisa MISTT_API_KEY.');
      }
      if (!response.ok) {
        throw new VoiceError('PROVIDER_FAILED', `mi-stt respondió ${response.status}.`);
      }
      const body = (await response.json()) as { text: string };
      return body.text;
    },
  };
}

export const miSttProvider = defineProvider({
  kind: 'stt',
  id: 'mi-stt',
  description: 'Mi proveedor de STT en la nube.',
  configSchema: miSttConfigSchema,
  fromEnv: (env) => ({ apiKey: readEnv(env, 'MISTT_API_KEY'), model: readEnv(env, 'MISTT_MODEL') }),
  create: (config) => miStt(config),
});
```

Un TTS es igual, con `kind: 'tts'` y `synthesize` devolviendo `{ data, mimeType }`. Mira `src/adapters/tts/elevenlabs.ts` (SDK) y `src/adapters/tts/macos-say.ts` (proceso local) como referencia.

Si tu TTS es un modelo de Python que conviene mantener cargado, no escribas el ciclo de vida: crea un script que llame a `serve()` de `scripts/local_tts_server.py` con tu función `synthesize(text)` y, en el adaptador, usa `localServerTts` de `adapters/shared/local-tts.ts`. Referencia: `src/adapters/tts/f5tts.ts` y `scripts/f5tts-server.py`.

### 2. Regístralo

`src/adapters/builtin.ts`:

```ts
export const builtinProviders = [whisperCpp, elevenLabs, macosSay, kokoro, f5tts, qwen3tts, miSttProvider];
```

### 3. Pruébalo con el contrato

`test/adapters/mi-stt.test.ts`:

```ts
import { runSttContract } from '../../src/testing/contracts.js';
import { miStt } from '../../src/adapters/stt/mi-stt.js';

const fakeFetch = (async () => new Response(JSON.stringify({ text: 'hola' }))) as typeof fetch;

runSttContract({
  name: 'mi-stt (fetch simulado)',
  create: () => miStt({ apiKey: 'test', model: 'm' }, { fetch: fakeFetch }),
});
```

Añade tus propios casos: parámetros enviados, mapeo de errores, configuración.

### 4. Úsalo

```sh
CLAUDOICE_STT=mi-stt
MISTT_API_KEY=...
```

## B. Sin fork: Claudoice como librería

```ts
#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { afplayCue, afplayPlayer, createListen, createSpeak, createVoiceServer, ffmpegMic } from 'claudoice';
import { miStt } from './mi-stt.js';
import { miTts } from './mi-tts.js';

const server = createVoiceServer({
  listen: createListen({
    source: ffmpegMic(),
    stt: miStt({ apiKey: process.env.MISTT_API_KEY! }),
    cue: afplayCue(),
    language: 'es',
    endpointer: { silenceMs: 1_500 },
  }),
  speak: createSpeak({ tts: miTts(/* … */), player: afplayPlayer() }),
});

await server.connect(new StdioServerTransport());
```

Apunta el `.mcp.json` de tu plugin a ese archivo y reutiliza `plugins/claude-code/commands/converse.md`.

Las suites de contrato están en `claudoice/testing`:

```ts
import { runSttContract, runTtsContract } from 'claudoice/testing';
```

## Otros puntos de extensión

| Quieres cambiar… | Implementa / configura |
|---|---|
| Micrófono (Linux, sox, WebRTC) | `AudioSource` que emita PCM16 mono 16 kHz |
| Reproductor (Linux `paplay`, `ffplay`) | `AudioPlayer` que resuelva al terminar |
| Sensibilidad del VAD | `createListen({ endpointer: { silenceMs, noiseMarginDb, … } })` |
| Frases de salida o filtros | `createListen({ policy: createTranscriptPolicy({ exitPhrases, hallucinations }) })` |
| Instrucciones de estilo | `createVoiceServer({ instructions })` |
