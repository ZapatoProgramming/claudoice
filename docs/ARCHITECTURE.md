# Arquitectura

Claudoice sigue **puertos y adaptadores** (arquitectura hexagonal). El objetivo: que cambiar el STT, el TTS, el micrófono, el reproductor o el host no obligue a reescribir la lógica de voz.

## Capas

```
  Claude Code / OpenCode / otro cliente MCP
                │ agents/       perfil del host
                │ conversation/ flujo y presentación compartidos
                ▼
                ┌──────────────────────────────┐
                │ mcp/        (entrada)        │
                └──────────────┬───────────────┘
                               ▼
                ┌──────────────────────────────┐
                │ core/       (lógica pura)    │
                │  listen · speak · endpointer │
                │  transcript-policy · ports   │
                └──────────────▲───────────────┘
                               │ implementan los puertos
                ┌──────────────┴───────────────┐
                │ adapters/   (salida)         │
                │  whisper-cpp · elevenlabs    │
                │  macos-say · kokoro · f5tts  │
                │  ffmpeg · afplay             │
                └──────────────────────────────┘

  main.ts: composition root. Resuelve host, proveedores, reserva y sesión;
           después conecta el adaptador MCP por stdio.
```

**Regla de dependencias**

| Capa | Puede importar | No puede importar |
|---|---|---|
| `core/` | solo `core/` | Node (`node:*`), librerías externas, `adapters/`, `mcp/`, `agents/` |
| `adapters/` | `core/`, librerías externas, `adapters/shared` | `mcp/`, otros adaptadores |
| `agents/profile.ts` | `core/` (errores) | MCP, proveedores de audio, Node |
| `conversation/` | contrato y perfiles de `agents/profile.ts` | MCP, Node, proveedores de audio |
| `agents/context.ts`, `agents/claude-code/` | perfil, flujo compartido, APIs del host y Node | proveedores de audio |
| `mcp/` | `core/`, perfil, flujo compartido, SDK de MCP, zod | `adapters/`, hooks concretos |
| `main.ts` | todo | — |

Consecuencia: el núcleo se prueba con fakes en memoria y cualquier proveedor nuevo hereda el VAD, la política de transcripción, la gestión de errores y la cancelación.

## Frontera con el agente

- `AgentProfile` describe nombres de herramientas, etiqueta del asistente, comando de entrada y quién muestra las transcripciones. Los perfiles incluidos son `generic`, `claude-code` y `opencode`.
- `resolveAgentContext` lee `CLAUDOICE_AGENT` y `CLAUDOICE_PROJECT_DIR`. Las variables de un host solo se consultan desde su perfil; un proceso de OpenCode no hereda accidentalmente `CLAUDE_PROJECT_DIR`.
- `createConversationPrompt` es la fuente única del bucle, personalidad, avisos de trabajo y reglas de salida. MCP lo publica como prompt `converse`; el build genera `plugins/claude-code/commands/converse.md` con el frontmatter de Claude Code.
- El hook `PostToolUse` y su `systemMessage` viven en `agents/claude-code/`. Los clientes sin ese hook reciben instrucciones para que el asistente escriba las transcripciones.
- `createVoiceMcpServer(session, options)` recibe una `VoiceSession` ya compuesta y solo adapta el protocolo. `createVoiceServer(options)` conserva el atajo anterior para consumidores que quieren componer todo en una llamada.

**Límite de identidad:** una conexión MCP no equivale necesariamente a un chat. `main.ts` crea una sesión por conexión stdio. El plugin TUI nativo de OpenCode evita ese límite al lanzar un proceso privado por `sessionID`; el perfil MCP por sí solo no resuelve el aislamiento entre chats que comparten conexión. Ver [integraciones de agentes](AGENT_INTEGRATIONS.md).

## Puertos (`src/core/ports.ts`)

| Puerto | Responsabilidad | Implementaciones |
|---|---|---|
| `SpeechToText` | WAV PCM16 mono 16 kHz → texto crudo | `whisper-cpp` |
| `TextToSpeech` | texto → `AudioClip` | `elevenlabs`, `macos-say`, `kokoro`, `f5tts`, `qwen3tts` |
| `AudioSource` | micrófono → trozos PCM16 | `ffmpegMic` |
| `AudioPlayer` | reproduce un `AudioClip` hasta el final | `afplayPlayer` |
| `Cue` | señal de micrófono abierto | `afplayCue` |
| `SessionLock` | qué chat tiene la voz | `fileSessionLock`, `createMemoryLockHub` |

Los puertos de audio aceptan `signal: AbortSignal`: cuando el host cancela la tool, el adaptador detiene su proceso o petición. La tecla y la propagación de cancelación dependen del host.

`SpeechToText` y `TextToSpeech` pueden implementar además `VoiceResource` (`warmUp` / `release`, ambos opcionales) cuando tienen algo costoso que mantener vivo, como un modelo cargado. Ver [Recursos de los proveedores](#recursos-de-los-proveedores).

## Flujo de `listen`

```
source.frames() ─► cueGate ─► endpointer
                   │           calibra ruido 300 ms → voz ≥150 ms → silencio ≥ SILENCE_MS
                   │
                   ├─ 300 ms de calibración: pasan tal cual
                   ├─ cue.play(): tink con el micro ya abierto; el audio se retiene mientras suena
                   └─ al terminar, locateCue busca el tink (inicio · duración de afinfo · 100 ms de resonancia)
                      ├─ found  → se descarta hasta su final; el resto pasa
                      └─ absent → no se oyó (auriculares) o seguía sonando fuerte (era voz): pasa todo
endpointer
   ├─ no_speech / timeout ─► {"status":"no_speech"}
   ├─ dead_input ──────────► VoiceError MIC_UNAVAILABLE (permiso de micro)
   └─ speech ─► encodeWav ─► stt.transcribe ─► transcriptPolicy
                                               ├─ ok    {"status":"ok","text"}
                                               ├─ exit  {"status":"exit","text"}
                                               └─ alucinación/vacío → no_speech
```

**Por qué el micro se abre antes del tink**: medido en macOS, afplay sale ~0,5 s después de que acabe el sonido y ffmpeg tarda ~0,26 s en entregar el primer audio. Con el orden inverso se perdía más de un segundo de lo que el usuario decía nada más oír el tink. Si la señal no termina en 3 s, la puerta deja de retener audio.

Al obtener resultado, `listen` deja de leer el micrófono y detiene el tink si aún suena. El micrófono sigue abierto (ver abajo).

### Micrófono abierto durante la sesión (`listen.open` / `listen.close`)

Antes de cada tink había que arrancar ffmpeg (~0,28 s medidos) y calibrar 150 ms. Para ahorrarlo, el micrófono queda abierto toda la sesión:

```
sin lector ────► el audio se descarta; solo se conservan los últimos 150 ms
arm / listen ──► esos 150 ms entran primero: calibran endpointer y puerta, y el tink suena al momento
                 (micro recién abierto → no hay tramo reciente: se calibra en vivo, como antes)
```

- **Se abre** en `start_voice` y al empezar `speak` o `ask`, siempre con la voz ya reservada.
- **Se cierra** en `end_voice`, al encontrar la voz ocupada o perderla durante una operación, si `listen` descubre que otro chat la usó entretanto, al cancelar una escucha y tras 60 s sin ninguna escucha en curso.
- **La voz de Claude no entra**: mientras suena no hay lector, así que se descarta. Cuando `speak` arma, el tramo reciente es posterior a la voz: afplay sale 0,2–0,4 s después del final del audio y `speak` espera 100 ms más.

### Qué micrófono (`MicrophoneSelector`, `src/core/microphone.ts`)

Con `CLAUDOICE_MIC_DEVICE=ask` (por defecto) el usuario elige el micrófono por su nombre; un índice cambia de sitio cuando aparece otro dispositivo. La selección vive en `main.ts`, fuera de la sesión: sobrevive a que el `.env` cambie y la sesión se recomponga. `ffmpegMic` consulta el dispositivo cada vez que abre el micrófono.

```
start_voice ─► begin(): olvida la elección anterior y lista las entradas
               ├─ una sola ─► elegida; el micrófono se abre como siempre
               └─ varias ───► {"status":"started","chooseMicrophone":{"available","last"}}; no se abre ninguno
set_microphone(name) ─► cierra el micrófono abierto y abre el elegido
listen / ask con la pregunta pendiente ─► {"status":"choose_microphone",…} sin grabar ni hablar
listen / ask ─► MIC_UNAVAILABLE ─► ¿el elegido sigue conectado?
                                   ├─ sí → el error llega tal cual
                                   └─ no → {"status":"choose_microphone","available","lost"}
```

- **La pregunta se hace por texto**, con el selector del host (o el diálogo del plugin TUI de OpenCode), nunca con `ask`: sin micrófono elegido no se podría oír la respuesta.
- **Desconexión sin error**: al desconectar unos auriculares, avfoundation puede dejar de entregar audio sin que ffmpeg termine. `ffmpegMic` lo da por perdido tras 5 s sin audio (`DEFAULT_MIC_STALL_MS`), contados desde el primer audio porque el permiso de micrófono puede tardar en concederse.
- Con la pregunta pendiente, `speak` habla (para avisar de la desconexión) pero no abre ni arma el micrófono.

### Escucha armada (`listen.arm` / `listen.disarm`)

Entre que la voz de Claude calla y el modelo llama a `listen` pueden pasar varios segundos. Si el micrófono esperara a esa llamada, el usuario oiría el tink tarde. Por eso la sesión arma la escucha en cuanto la cola de voz se vacía:

```
speak ─► disarm ─► open ─► encola ─► (frases) ─► 100 ms ─► arm      (salvo listenAfter: false)
arm ────► tink ya (micro abierto y calibrado); lo que llega (sin el tink) se retiene en memoria
listen ─► ¿la voz sigue siendo de este chat? no → close
          └─ toma lo armado (o empieza a grabar) ─► endpointer: primero lo retenido, luego lo que llega
```

- **El límite de `listen` cuenta desde la llamada**: `maxMs` = audio retenido + `maxSeconds`, porque lo retenido se analiza al momento.
- **Caducidad**: si en 60 s no llega `listen`, lo retenido se descarta y el micrófono se cierra.
- **Se desarma** (se descarta lo armado, el micrófono sigue abierto) al empezar `speak` o `ask`, que grabarían la voz de Claude.
- `listenAfter: false` en `speak` evita el tink cuando no se espera respuesta (despedida, aviso de progreso).

## Flujo de `speak`: la cola de voz

`speak` encola y devuelve al momento: Claude sigue trabajando mientras suena (`core/speech-queue.ts`).

- **Idea a idea**: `splitIdeas` parte la respuesta en sus líneas; las frases de una misma línea se generan juntas, así suenan seguidas y con su entonación. Mientras suena una línea se genera la siguiente, y nunca más de una por delante. Claude separa con un salto de línea solo las ideas independientes.
- **Respuestas y pasos**: las respuestas nunca se descartan. Un paso (lo que Claude está haciendo) solo suena si es lo último de la cola y tiene menos de 8 s; si llega otro paso o una respuesta, se descarta.
- **Reserva**: cada frase suena bajo la reserva de la voz, como cualquier operación. Si otro chat la toma, la cola se corta y lo pendiente se descarta.
- **Silencio antes de escuchar**: `listen` y `ask` esperan a que la cola se vacíe; tras la última frase hay una pausa de 100 ms para que la calibración del micrófono no capte la cola de la voz de Claude. Mientras el micrófono graba, los pasos no suenan.
- **Errores**: un fallo de síntesis o reproducción ocurre después de que `speak` devolviera; lo informa la siguiente operación de voz.
- `ask` lee la pregunta en bloque, tras la cola. La conversación nativa de OpenCode usa `speak` con `wait: true`.

### Canal de pasos (Claude Code)

Los hooks del host no pueden llamar al servidor MCP: son procesos aparte. Cada servidor de Claude Code escucha en un socket Unix (`~/.cache/claudoice/channels/<pid>.sock`, permisos 0600) y lo anuncia en `voice.lock` con la reserva. El hook lee la reserva y envía una línea JSON:

```
PreToolUse (Bash, Agent) ─► narrate.mjs ─► {"type":"step","text":<description>} ─► cola: paso
UserPromptSubmit         ─► narrate.mjs ─► {"type":"interrupt"}                ─► termina la frase y calla
```

- Sin `voice.lock`, el hook sale en `sh` sin arrancar Node; con él, tarda unos 50 ms y nunca más de 300 ms.
- El servidor solo atiende los mensajes de su sesión: el hook de `start_voice` le pasa el `session_id` de Claude Code.
- Al arrancar, el servidor borra los sockets de procesos muertos.

## Flujo de `ask`

`ask` no añade puertos: compone los casos de uso `speak` y `listen`, así que funciona con cualquier STT/TTS.

```
formatChoicePrompt ─► speak   "¿…? Uno, X: … Dos, Y: … Te recomiendo la opción uno."
listen ─► matchChoice          por número/ordinal ("la dos", "la última") o por nombre ("la de ElevenLabs")
          ├─ selected ────────► {"status":"selected","option","label","text"}
          ├─ repeat (≤2) ─────► vuelve a speak
          ├─ no_speech (≤1) ──► vuelve a listen, después {"status":"no_answer"}
          ├─ exit ────────────► {"status":"exit"}  (salvo que "Termina" sea una opción)
          └─ unclear ─────────► {"status":"unclear","text"}  → Claude interpreta o confirma
```

`matchChoice` es conservador a propósito: si la respuesta apunta a cero o a varias opciones, o expresa duda ("ninguna", "no sé", "las dos"), devuelve `unclear` y la decisión queda en manos de Claude, que entiende mejor las respuestas libres.

## Un solo chat con voz (`core/voice-session.ts`)

En la integración de Claude Code, cada chat arranca su propio proceso del servidor. El servidor stdio reserva por proceso/conexión, no por una identidad universal de chat. Para que esas sesiones no escuchen y hablen a la vez, `createVoiceSession` envuelve `listen`, `speak` y `ask`:

```
start_voice ─► lock.acquire()          started | busy {label, activeForMinutes}
               └─ started → resources.warmUp()   en segundo plano, sin esperar
start_voice {takeover} ─► acquire       el otro chat pierde la reserva

listen/speak/ask ─► lock.acquire()      libre → la toma · de otro → resources.release() + {"status":"paused"} sin tocar micro ni altavoz
                   └─ durante la operación: lock.isMine() cada 300 ms
                      └─ perdida → aborta la operación (mata ffmpeg/afplay) → resources.release() → {"status":"paused","by":…}
end_voice ─► lock.release() → resources.release() tras CLAUDOICE_KEEP_WARM_MINUTES
               └─ durante el margen: si otro chat toma la voz → release al momento
                                     si este chat vuelve a usar la voz → se anula
sin end_voice ─► ninguna operación en max(CLAUDOICE_KEEP_WARM_MINUTES, 1 min) → resources.release()
                 └─ la siguiente operación → resources.warmUp() en segundo plano
```

`fileSessionLock` guarda `{id, pid, label, since}` en `~/.cache/claudoice/voice.lock`:

- **Compartida entre hosts**: Claude Code y otro cliente usan la misma ruta; la etiqueta incluye el host y el proyecto.
- **Creación exclusiva** (`wx`): dos chats no pueden reservarla a la vez.
- **Takeover atómico**: escritura temporal + `rename`.
- **Caducidad por PID**: si el proceso dueño ya no existe, la reserva cuenta como libre.
- **Liberación al salir**: `main.ts` la borra en `exit`, `SIGINT`, `SIGTERM`, `SIGHUP` y al cerrarse stdin.

Si dos procesos compiten a la vez por una reserva caducada y ambos creen haberla ganado, el perdedor lo detecta en su siguiente comprobación de `isMine()` y queda en pausa.

## Recursos de los proveedores

`main.ts` pasa el STT y el TTS como `resources` a `createVoiceSession`, y entrega esa sesión a `createVoiceMcpServer`. La sesión de voz llama a `warmUp` al empezar (`start_voice`) y a `release` al descubrir que otra sesión tiene la voz o, tras `CLAUDOICE_KEEP_WARM_MINUTES` (5 por defecto), al terminar (`end_voice`): así retomar la conversación poco después no recarga el modelo. Un proveedor sin nada que mantener vivo simplemente no implementa esos métodos.

`warmUp` no bloquea `start_voice`: el recurso termina de prepararse mientras Claude saluda. Si falla, el error se ignora ahí y reaparece, con su mensaje, en la primera frase. Por eso `transcribe` y `synthesize` deben funcionar aunque nadie haya llamado a `warmUp`.

### Whisper residente (`adapters/stt/whisper-cpp.ts`)

Cargar `ggml-large-v3-turbo` tarda segundos. Con `whisper-cli` ese coste se pagaba en cada frase; ahora se paga una vez por conversación:

```
warmUp / primera frase ─► ¿existe el modelo? ─► whisper-server -m … --host 127.0.0.1 --port <libre>
                                                 └─ sondea GET /health (503 cargando → 200 listo)
transcribe ─► POST /inference  multipart: file (WAV), language, prompt, response_format=json, no_timestamps
release ───► SIGTERM (SIGKILL a los 3 s)
```

- **Un servidor por proceso MCP** (por chat en la integración de Claude Code), y solo mientras esa sesión tiene la voz (más el margen tras `end_voice`).
- **Cancelar una frase no detiene el servidor**: solo deja de esperar; el modelo sigue cargado para la siguiente.
- **Timeout de inferencia (60 s)**: si una frase no responde, el servidor se da por colgado, se detiene y la siguiente frase lanza uno nuevo.
- **Si el proceso muere**, la siguiente frase lo relanza. Si no llega a arrancar, el error se devuelve y el siguiente uso lo reintenta.
- **Sin huérfanos**: el adaptador mata `whisper-server` en el `exit` del servidor MCP (que `main.ts` provoca también con `SIGINT`, `SIGTERM`, `SIGHUP` y al cerrarse stdin). Para lo que eso no cubre (un `SIGKILL` al proceso MCP), cada `whisper-server` se anota en `~/.cache/claudoice/children/<pid>.json` con el PID de su dueño y una firma de su línea de comando (`whisper-server`, `--port N`). Al arrancar cualquier servidor MCP, y antes de lanzar otro modelo, se matan los registrados cuyo dueño ya no existe y cuya línea de comando coincide (así no se mata a un proceso que heredó el PID).
- Si el usuario cancela con Esc y nunca se llama a `end_voice`, el servidor se detiene tras `CLAUDOICE_KEEP_WARM_MINUTES` sin ninguna operación de voz (como mínimo 1 minuto, lo que tarda en cerrarse el micrófono), o antes si otro chat toma la voz. La siguiente operación vuelve a preparar STT y TTS a la vez.

### Kokoro residente (`adapters/tts/kokoro.ts`)

Kokoro es un modelo de Python (torch), así que el adaptador lanza `scripts/kokoro-server.py` con el mismo ciclo de vida que Whisper. Lo común vive en `adapters/shared/`:

| Módulo | Qué comparte | Lo usan |
|---|---|---|
| `local-server.ts` | arranque en un puerto libre, sondeo de `/health`, parada, registro de huérfanos | whisper-cpp, kokoro, f5tts |
| `resident-server.ts` | servidor que vive entre peticiones: arranque perezoso, relanzamiento si muere, timeout por petición | whisper-cpp, `local-tts.ts` |
| `local-tts.ts` | cliente del protocolo `POST /synthesize` → WAV | kokoro, f5tts |
| `scripts/local_tts_server.py` | el mismo protocolo del lado de Python | `kokoro-server.py`, `f5tts-server.py` |

Un TTS local nuevo en Python solo aporta su `synthesize(text)` en un script y su configuración y argumentos en el adaptador.

```
warmUp / primera frase ─► .venv/bin/python scripts/kokoro-server.py --port <libre> --lang e --voice … --speed …
                           └─ carga modelo y voz, genera una frase de prueba y solo entonces abre el puerto
synthesize ─► POST /synthesize  {"text": "…"}  → audio/wav PCM16 mono 24 kHz
release ───► SIGTERM (SIGKILL a los 3 s)
```

- Mismas garantías que Whisper: cancelar no lo detiene, timeout de 60 s por frase con relanzamiento, relanzamiento si muere.
- La firma de huérfano es `kokoro-server.py` + `--port N`, no el ejecutable: el Python de macOS puede reescribir `argv[0]`.

### F5-TTS residente (`adapters/tts/f5tts.ts`)

Clona la voz de un audio de referencia (por defecto `src/voices_references/ref_5s.wav` con su transcripción en `ref_5s.txt`) usando el checkpoint en español `jpgallegoar/F5-Spanish`. Mismo ciclo de vida y protocolo que Kokoro:

```
warmUp / primera frase ─► ¿existen el audio y la transcripción de referencia? (CONFIG_INVALID si no)
                           ├─► ffmpeg highpass + arnndn (RNNoise) → ~/.cache/claudoice/voices/<hash>.wav (si no existe ya)
                           └─► .venv/bin/python scripts/f5tts-server.py --port <libre> --ref-audio … --ref-text … --checkpoint … --seed …
                                └─ carga modelo y vocoder, prepara la referencia con una frase de prueba y abre el puerto
synthesize ─► POST /synthesize  {"text": "…"}  → audio/wav PCM16 mono 24 kHz
```

- **Semilla fija** (`F5TTS_SEED`): sin ella, cada frase sonaría con un timbre ligeramente distinto.
- **Transcripción obligatoria**: sin ella F5-TTS transcribiría la referencia con Whisper en cada arranque.
- **Referencia sin ruido** (`adapters/shared/voice-cleanup.ts`, también para Qwen3-TTS): el modelo clona el ruido de fondo junto con la voz, así que se le pasa una copia limpiada con un paso alto a 60 Hz y RNNoise (`scripts/rnnoise-sh.rnnn`). La copia se nombra por el hash del original y del filtro: se reutiliza entre arranques y se rehace si cualquiera cambia. `CLAUDOICE_CLEAN_REF_AUDIO=false` la desactiva.
- **Tiempos más holgados** que Kokoro: 5 min de arranque (la primera vez descarga ~1,4 GB) y 120 s por frase.

## Registro de proveedores (`src/adapters/registry.ts`)

Cada adaptador exporta una definición:

```ts
defineProvider({ kind, id, description, configSchema, fromEnv, create })
```

`main.ts` elige por `CLAUDOICE_STT` / `CLAUDOICE_TTS`, valida la configuración con zod y construye el puerto. Si falta configuración, el servidor **arranca igualmente** con un puerto que falla al usarse (`unavailablePort`): el mensaje llega a Claude como resultado de la tool en lugar de un servidor MCP caído.

## Errores

Todo lo que sale del núcleo es `VoiceError` con un `code`:

| Código | Cuándo |
|---|---|
| `INVALID_INPUT` | texto vacío, formato de audio no soportado |
| `CONFIG_INVALID` | proveedor desconocido, variable ausente o inválida, API key rechazada |
| `MODEL_MISSING` | modelo local no descargado |
| `MIC_UNAVAILABLE` | ffmpeg ausente, micrófono sin permiso o caído |
| `PROVIDER_FAILED` | fallo del STT/TTS (red, cuota, proceso) |
| `PLAYBACK_FAILED` | fallo del reproductor |
| `ABORTED` | el usuario canceló |

`mcp/server.ts` los convierte en `isError: true` con el texto `[CODIGO] mensaje`.

## Decisiones

- **stdout es sagrado**: el transporte MCP usa stdio. Ningún `spawn` hereda stdio y los logs van a stderr.
- **`listen` ≤ 100 s**: Claude Code pasa a segundo plano las tools que tardan más de 2 min, lo que rompería el bucle.
- **VAD por energía en el núcleo** en lugar del VAD de cada proveedor: el mismo comportamiento para cualquier STT, sin dependencias nativas.
- **STT por lotes**: el puerto recibe el clip completo. Un proveedor en streaming puede implementarlo acumulando; el streaming nativo queda fuera de alcance.
