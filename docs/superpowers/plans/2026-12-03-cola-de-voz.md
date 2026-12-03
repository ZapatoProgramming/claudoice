# Cola de voz — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `speak` encola y devuelve al momento, las respuestas suenan frase a frase, y cada comando y agente que lanza Claude se narra en voz mediante un hook que habla con el servidor por un socket local.

**Architecture:** Una cola en el núcleo (`speech-queue`) genera una frase por delante de la que suena y reproduce cada frase bajo la reserva de la voz. La sesión la usa para `speak`, espera a que se vacíe antes de escuchar y recibe pasos e interrupciones. Un socket Unix por proceso servidor, anunciado en `voice.lock`, recibe los mensajes de los hooks `PreToolUse` (Bash, Agent) y `UserPromptSubmit`.

**Tech Stack:** TypeScript, Node ≥ 22 (`node:net`), zod, MCP SDK, vitest.

**Spec:** `docs/superpowers/specs/2026-12-03-cola-de-voz-design.md`

## Global Constraints

- El usuario ejecuta los tests (`npm test`); el implementador los escribe y no los ejecuta. Compilar (`npm run build`) sí, al final de cada tarea.
- No hacer commits salvo que el usuario lo pida.
- Textos, comentarios y nombres de tests en español, con el estilo de los existentes.
- Los hooks nunca escriben en stdout, nunca fallan y nunca cambian la entrada de la herramienta.
- Sin voz activa, el hook sale en `sh` antes de arrancar Node.
- Valores fijados por la spec: pasos descartados a los 8 s; una frase generada por delante; pausa de 100 ms tras la última frase (`DEFAULT_SETTLE_MS`); conexión del hook con límite de 300 ms; pasos recortados a 150 caracteres; `end_voice` espera como mucho 30 s.
- Versión 0.8.0: se cambia en `package.json` (y `package-lock.json`); `npm run build` la copia al manifiesto del plugin y a `plugins/claude-code/server/package.json`.
- Instalar sigue siendo `/plugin` + `/claudoice:setup`: nada nuevo que instalar.

## Review Focus

- Texto que queda vacío al partirlo (`'  '`, `'...'`): `speak` rechaza con `INVALID_INPUT`, como hoy. Test en Task 3.
- `interrupt` con la cola vacía: no hace nada y el siguiente `say` suena entero. Test en Task 2.
- Un socket huérfano (el archivo existe, el servidor murió): el hook termina sin error y antes de 300 ms. Test en Task 4.
- Otra sesión toma la voz mientras suena la cola: se corta, se descarta lo pendiente y el siguiente `speak` devuelve `paused`. Test en Task 3.
- Dos `speak` seguidos (aviso y respuesta): el segundo no espera al primero y suenan los dos, en orden. Test en Task 2.

Limitación conocida, fuera de alcance: Esc no corta la voz encolada; el siguiente mensaje escrito sí (hook `UserPromptSubmit`).

---

### Task 1: Partir el texto en frases

**Files:**
- Create: `src/core/sentences.ts`
- Test: `test/core/sentences.test.ts`

**Interfaces:**
- Produces: `export const MIN_SENTENCE_CHARS = 12;` y `export function splitSentences(text: string): string[]` (frases recortadas, sin vacías, en orden).

- [ ] **Step 1: Tests** (`describe('splitSentences')`):
  - `'Sí. En local está Parakeet. Eso sí, el texto llegaría antes.'` → `['Sí.', 'En local está Parakeet.', 'Eso sí, el texto llegaría antes.']` (la primera, aunque corta, va sola).
  - `'Tarda 0,67 s y la versión 3.5 va bien.'` → una sola frase.
  - `'Hable con el Sr. Pérez mañana. Luego seguimos con lo demás.'` → `['Hable con el Sr. Pérez mañana.', 'Luego seguimos con lo demás.']`.
  - `'¿Le parece bien así? ¡Hecho!'` → `['¿Le parece bien así? ¡Hecho!']` (la última, corta, se une a la anterior).
  - `'Primera línea sin punto\nSegunda línea también'` → dos frases.
  - `'Bueno… veamos qué pasa aquí dentro.'` → `['Bueno…', 'veamos qué pasa aquí dentro.']`.
  - `'   '` y `'...'` → `[]`.
  - Un texto de 300 caracteres sin puntuación → una sola frase.
- [ ] **Step 2: Implementar.** Corta tras `.`, `?`, `!`, `…` seguidos de espacio, y en saltos de línea. No corta tras las abreviaturas `Sr.`, `Sra.`, `Srta.`, `Dr.`, `Dra.`, `Ud.`, `Uds.`, `etc.`, `ej.`, `aprox.`, `núm.`, `vs.` (sin distinguir mayúsculas). Descarta fragmentos sin letras ni dígitos. Un fragmento de menos de `MIN_SENTENCE_CHARS`, salvo el primero, se une al siguiente; si es el último, al anterior.
- [ ] **Step 3: Compilar** — `npm run build` sin errores.

### Task 2: Cola de voz

**Files:**
- Create: `src/core/speech-queue.ts`
- Test: `test/core/speech-queue.test.ts`

**Interfaces:**
- Consumes: `splitSentences` (Task 1); `DEFAULT_SETTLE_MS` de `src/core/speak.ts`; `asVoiceError`, `VoiceError` de `src/core/errors.ts`; `TextToSpeech`, `AudioPlayer` de `src/core/ports.ts`.
- Produces:
  ```ts
  export const DEFAULT_STEP_MAX_AGE_MS = 8_000;
  export type PlaybackOutcome = 'ok' | 'paused';
  /** Reproduce una frase con la voz reservada; 'paused' si otro chat la tomó. */
  export type PlaybackGuard = (play: (signal: AbortSignal) => Promise<void>) => Promise<PlaybackOutcome>;
  export interface SpeechQueueHooks {
    readonly guard?: PlaybackGuard;                        // por defecto, reproduce sin reserva
    readonly onIdle?: (outcome: PlaybackOutcome) => void;  // al vaciarse tras haber sonado algo
  }
  export interface SpeechQueueOptions extends SpeechQueueHooks {
    readonly tts: TextToSpeech;
    readonly player: AudioPlayer;
    readonly settleMs?: number;      // DEFAULT_SETTLE_MS
    readonly stepMaxAgeMs?: number;  // DEFAULT_STEP_MAX_AGE_MS
    readonly now?: () => number;
    readonly wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  }
  export interface SpeechQueue {
    say(text: string): void;          // respuesta: se parte en frases; nunca se descarta salvo interrupt/stop
    step(text: string): void;         // paso: solo suena si es lo último de la cola y tiene < stepMaxAgeMs
    interrupt(): void;                // termina la frase que suena y descarta lo pendiente
    stop(): void;                     // corta ya y descarta lo pendiente
    idle(signal?: AbortSignal): Promise<void>; // cola vacía y en silencio (tras settleMs), o signal abortado
    takeError(): VoiceError | undefined;       // primer error desde la última llamada, una sola vez
  }
  export function createSpeechQueue(options: SpeechQueueOptions): SpeechQueue;
  ```

- [ ] **Step 1: Tests** (dobles: un TTS que devuelve `{ data: new TextEncoder().encode(text), mimeType: 'audio/wav' }` y registra cada `synthesize`; un reproductor que registra el texto de cada clip y no resuelve hasta que el test lo suelta; `now` y `wait` controlados):
  - `say('Sí. En local está Parakeet.')` reproduce `['Sí.', 'En local está Parakeet.']` en orden, y `say` devuelve antes de que empiece a sonar nada.
  - Mientras suena la primera frase ya se pidió la segunda al TTS, y no la tercera (una por delante).
  - Dos `say` seguidos ("Deme un momento." y una respuesta) suenan los dos, en orden.
  - `step('Mido Whisper')` con la cola vacía suena.
  - Un paso seguido de otro paso: solo suena el segundo.
  - Un paso seguido de un `say`: el paso no suena; la respuesta sí.
  - Un paso que espera más de 8 000 ms (avanzar `now`) mientras suena una respuesta larga: no suena.
  - Un paso ya generado por adelantado que deja de ser lo último antes de sonar: no se reproduce.
  - `interrupt()` mientras suena la frase 1 de 3: la frase 1 termina (no se aborta su `signal`), la 2 y la 3 no suenan.
  - `interrupt()` con la cola vacía y después `say('Hola de nuevo.')`: suena.
  - `stop()` mientras suena: se aborta el `signal` del reproductor y no suena nada más.
  - `idle()` resuelve tras la última frase y `wait(100)`; con la cola vacía resuelve al momento; con un `signal` abortado, resuelve sin esperar.
  - Un `guard` que devuelve `'paused'`: se descarta lo pendiente y `onIdle('paused')`; con `'ok'` al terminar, `onIdle('ok')` una vez.
  - El TTS falla en la frase 2 de 3: la 1 y la 3 suenan; `takeError()` devuelve un `VoiceError` `PROVIDER_FAILED` y la segunda llamada `undefined`. Un fallo del reproductor da `PLAYBACK_FAILED`. Un fallo tras `stop()` no se guarda.
- [ ] **Step 2: Implementar `createSpeechQueue`.** Elementos `{ kind: 'reply' | 'step'; text; at; clip?: Promise<AudioClip> }`. Un solo bucle: mientras haya elementos, poda los pasos (un paso sobrevive solo si es el último y `now() - at < stepMaxAgeMs`), saca el primero, pide por adelantado el clip del siguiente que sobreviva a la poda y reproduce el actual con `guard`. Vuelve a podar antes de reproducir un paso. La síntesis adelantada usa un `AbortController` propio que `interrupt` y `stop` abortan. Tras la última frase, `wait(settleMs)`, resuelve los `idle` pendientes y llama a `onIdle`.
- [ ] **Step 3: Compilar** — `npm run build` sin errores.

### Task 3: La sesión usa la cola

**Files:**
- Modify: `src/core/voice-session.ts` (`SessionSpeakRequest`, `VoiceSession`, `DisposableVoiceSession`, `VoiceSessionOptions`, `start`, `end`, `dispose`, `listen`, `speak`, `ask`)
- Modify: `src/core/reloadable-session.ts` (reenviar `step` e `interrupt`; `rebuild` espera `drained`)
- Modify: `src/core/native-conversation.ts:101,146` (`wait: true`)
- Modify: `src/main.ts` (`buildSession`: `speechQueue`)
- Test: `test/core/voice-session.test.ts`, `test/core/reloadable-session.test.ts`, `test/core/native-conversation.test.ts`

**Interfaces:**
- Consumes: `createSpeechQueue`, `SpeechQueue`, `SpeechQueueHooks`, `PlaybackOutcome` (Task 2).
- Produces:
  - `VoiceSessionOptions.speechQueue?: (hooks: Required<SpeechQueueHooks>) => SpeechQueue` (sin él, `speak` bloquea como hoy).
  - `VoiceSessionOptions.endDrainLimitMs?: number` (por defecto `DEFAULT_END_DRAIN_LIMIT_MS = 30_000`).
  - `SessionSpeakRequest.wait?: boolean`: con `true`, `speak` resuelve cuando termina de sonar y abortar `signal` llama a `stop()`.
  - `VoiceSession.step(text: string): void` y `VoiceSession.interrupt(): void`.
  - `DisposableVoiceSession.drained(): Promise<void>`.

- [ ] **Step 1: Tests en `voice-session.test.ts`** (el helper `setup` acepta `speechQueue`; una cola falsa que registra `say`, `step`, `interrupt`, `stop` y deja resolver `idle` a mano, y otra real con TTS y reproductor falsos):
  - Con cola, `speak({ text: 'Hola.' })` devuelve `{ status: 'ok' }` antes de que se resuelva `idle`, y la cola recibió `say('Hola.')`.
  - `speak({ text: '...' })` rechaza con `INVALID_INPUT` y no encola nada.
  - `listen()` no llama al `listen` interno hasta que `idle` resuelve.
  - `speak` con `listenAfter` (por defecto) en modo voz: `arm` se llama cuando la cola avisa `onIdle('ok')`, no antes. Con `listenAfter: false` o en modo texto, no se llama.
  - `step('Mido Whisper')` llega a la cola tras `start`; no llega antes de `start`, ni tras `end`, ni entre `arm` y el final del `listen` siguiente, ni durante `ask`.
  - `interrupt()` se reenvía a la cola.
  - Un error guardado en la cola (`takeError`) lo devuelve el siguiente `speak` o `listen` como error de la herramienta, una sola vez.
  - Con la cola real sonando en el chat A, B toma la voz (`start({ takeover: true })`): el reproductor de A ve abortado su `signal`, no suena nada más y el siguiente `speak` de A devuelve `paused`.
  - `end()` espera a `idle`; si pasan `endDrainLimitMs` (en el test, 50), llama a `stop()` y termina.
  - `speak({ text: 'Hola.', wait: true })` resuelve después de `idle`; abortar su `signal` llama a `stop()`.
- [ ] **Step 2: Test en `reloadable-session.test.ts`**: `step` e `interrupt` llegan a la sesión actual; al recomponer, `dispose` de la anterior se llama después de que resuelve su `drained`.
- [ ] **Step 3: Test en `native-conversation.test.ts`**: las llamadas a `speak` de la conversación nativa llevan `wait: true`.
- [ ] **Step 4: Implementar.** En `createVoiceSession`, crear la cola con `options.speechQueue?.({ guard, onIdle })`. `guard` envuelve cada frase en `exclusive(undefined, …)` y traduce un `Paused` en `'paused'`. `onIdle('ok')` arma el micrófono si el último `speak` pidió `listenAfter` y `micReady()`. Un indicador `capturing` (verdadero desde `arm` o durante `listen`/`ask`, falso al terminar) y otro `conversing` (de `start` a `end`) filtran `step`. `speak` y `listen` comprueban `takeError()` al empezar. `speak` valida con `splitSentences(text).length > 0`. `listen` y `ask` esperan a `queue.idle(signal)` antes de capturar. `ask` sigue usando el `speak` bloqueante de `options.ask`. `dispose` llama a `stop()`. En `main.ts`: `speechQueue: (hooks) => createSpeechQueue({ tts, player, ...hooks })`, con el mismo `afplayPlayer()` que `createSpeak`.
- [ ] **Step 5: Compilar** — `npm run build` sin errores.

### Task 4: Canal por socket y anuncio en `voice.lock`

**Files:**
- Create: `src/core/channel.ts`, `src/adapters/channel/socket-channel.ts`
- Modify: `src/adapters/lock/file-lock.ts` (`FileLockConfig.channel`, `LockRecord.channel`, `parseRecord`, `readVoiceChannel`)
- Test: `test/core/channel.test.ts`, `test/adapters/socket-channel.test.ts`, `test/adapters/file-lock.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // src/core/channel.ts
  export const MAX_STEP_CHARS = 150;
  export type ChannelMessage =
    | { readonly v: 1; readonly session: string; readonly type: 'step'; readonly text: string }
    | { readonly v: 1; readonly session: string; readonly type: 'interrupt' };
  export function parseChannelMessage(line: string): ChannelMessage | null;

  // src/adapters/channel/socket-channel.ts
  export const DEFAULT_CHANNELS_DIR: string;             // ~/.cache/claudoice/channels
  export const CHANNEL_TIMEOUT_MS = 300;
  export function channelPathFor(pid: number, dir?: string): string; // <dir>/<pid>.sock
  export interface Channel { close(): Promise<void>; closeSync(): void }
  export function listenChannel(path: string, onMessage: (message: ChannelMessage) => void): Promise<Channel>;
  export function sendChannelMessage(path: string, message: ChannelMessage, timeoutMs?: number): Promise<void>; // nunca rechaza
  export function reapChannels(dir?: string, isAlive?: (pid: number) => boolean): Promise<number>;

  // src/adapters/lock/file-lock.ts
  export function readVoiceChannel(path?: string): Promise<string | undefined>; // el `channel` del dueño vivo, si lo hay
  ```

- [ ] **Step 1: Tests en `channel.test.ts`**: una línea válida de cada tipo se parsea; se rechazan (`null`) JSON roto, `v` distinto de 1, `session` vacío, `type` desconocido y `step` sin `text`; un `text` de 400 caracteres se recorta a 150.
- [ ] **Step 2: Tests en `socket-channel.test.ts`** (con un directorio temporal propio): un mensaje enviado con `sendChannelMessage` llega a `onMessage`; una línea inválida no llega y el canal sigue aceptando mensajes; `close()` borra el archivo del socket; `listenChannel` sobre un archivo de socket viejo lo sustituye; el socket se crea con permisos `0600`; `sendChannelMessage` a una ruta inexistente o a un socket huérfano resuelve sin error en menos de 300 ms; `reapChannels` borra `<pid>.sock` de pids muertos y conserva los vivos.
- [ ] **Step 3: Tests en `file-lock.test.ts`**: con `channel` en la configuración, el registro escrito lo incluye; `readVoiceChannel` lo devuelve; devuelve `undefined` sin archivo, con un registro sin `channel` (versión anterior) o con un dueño muerto; un registro con `channel` sigue siendo válido para `owner()`.
- [ ] **Step 4: Implementar** con `node:net` (`createServer`, `createConnection`): una línea JSON por conexión, sin respuesta. `listenChannel` crea el directorio, borra un archivo viejo en la ruta y hace `chmod 0600` tras `listen`. `sendChannelMessage` resuelve también por error o por tiempo agotado (`CHANNEL_TIMEOUT_MS`).
- [ ] **Step 5: Compilar** — `npm run build` sin errores.

### Task 5: El servidor conoce su sesión y escucha el canal

**Files:**
- Modify: `src/agents/claude-code/transcript-path.ts` (añadir `sessionId` a `start_voice`)
- Modify: `src/mcp/schemas.ts` (`startVoiceInputShape.sessionId`), `src/mcp/server.ts` (`VoiceMcpServerOptions.onSession`, `start_voice`, descripción de `speak`)
- Modify: `src/main.ts` (canal, filtro de sesión, `channel` en `fileSessionLock`, limpieza al salir)
- Modify: `plugins/claude-code/hooks/hooks.json` (matcher `mcp__plugin_claudoice_claudoice__(listen|ask|start_voice)`)
- Test: `test/agents/claude-code/transcript-path.test.ts`, `test/mcp/server.test.ts`

**Interfaces:**
- Consumes: `listenChannel`, `channelPathFor`, `reapChannels`, `DEFAULT_CHANNELS_DIR` (Task 4); `VoiceSession.step`, `VoiceSession.interrupt` (Task 3).
- Produces: `export const SESSION_ID_ARG = 'sessionId';` en `transcript-path.ts`; `VoiceMcpServerOptions.onSession?: (sessionId: string) => void`.

- [ ] **Step 1: Tests en `transcript-path.test.ts`**: para `mcp__plugin_claudoice_claudoice__start_voice` con `session_id: 'abc'`, `updatedInput` conserva los argumentos y añade `sessionId: 'abc'`; sin `session_id`, devuelve `null`; `listen` y `ask` siguen como hoy.
- [ ] **Step 2: Tests en `server.test.ts`**: `start_voice` con `sessionId` llama a `onSession('abc')` antes de responder; sin él, no lo llama; la descripción de `speak` ya no contiene "espera a que termine de sonar".
- [ ] **Step 3: Implementar.** Nueva descripción de `speak`: `'Encola el texto para decirlo en voz alta y devuelve al momento: sigue trabajando mientras suena. Úsalo con la versión hablada y breve de tu respuesta: 1–3 frases en texto plano. Con listenAfter (por defecto), cuando termina de sonar deja el micrófono escuchando (salvo en modo escritura): lo que el usuario diga desde entonces lo recoge la siguiente llamada a listen, que espera a que termine de sonar lo encolado. Devuelve {"status":"ok"} o {"status":"paused"} si otro chat tomó la voz.'` En `main.ts`: `reapChannels()` al arrancar; `listenChannel(channelPathFor(process.pid), …)` que reenvía a `session.step` / `session.interrupt` solo si `message.session` coincide con el último `sessionId` recibido en `onSession`; `fileSessionLock({ label, channel })`; `channel.closeSync()` en el `process.on('exit')`. Si el canal no se puede abrir, se registra con `log` y el servidor sigue sin narración.
- [ ] **Step 4: Compilar** — `npm run build` sin errores.

### Task 6: Hooks que narran e interrumpen

**Files:**
- Create: `src/agents/claude-code/narration.ts`, `src/agents/claude-code/narrate-main.ts`
- Modify: `scripts/bundle-plugin.mjs:15-17` (entrada `'narrate.mjs'`), `plugins/claude-code/hooks/hooks.json`
- Test: `test/agents/claude-code/narration.test.ts`

**Interfaces:**
- Consumes: `ChannelMessage`, `MAX_STEP_CHARS` (Task 4); `readVoiceChannel` (Task 4); `sendChannelMessage` (Task 4).
- Produces: `export function narrationFor(hookInput: unknown): ChannelMessage | null`.

- [ ] **Step 1: Tests en `narration.test.ts`**:
  - `PreToolUse` de `Bash` con `description: 'Mido cuánto tarda Whisper'` y `session_id: 's1'` → `{ v: 1, session: 's1', type: 'step', text: 'Mido cuánto tarda Whisper' }`.
  - Igual para `Agent` y `Task`.
  - `Bash` sin `description`, o con una de solo espacios → `null`.
  - `Read`, `Edit` y las herramientas de Claudoice → `null`.
  - Una descripción de 400 caracteres → `text` de 150.
  - `UserPromptSubmit` con `session_id: 's1'` → `{ v: 1, session: 's1', type: 'interrupt' }`.
  - Sin `session_id`, o con una entrada que no es un objeto → `null`.
- [ ] **Step 2: Implementar `narrationFor`** y `narrate-main.ts`: lee stdin, `narrationFor`, `readVoiceChannel()`, `sendChannelMessage(channel, message)`. Todo dentro de un `catch` vacío, sin escribir en stdout. Añadir `'narrate.mjs': join(dist, 'agents', 'claude-code', 'narrate-main.js')` al bundle.
- [ ] **Step 3: `hooks.json`.** Añadir a `PreToolUse` una entrada con `"matcher": "Bash|Agent|Task"` y a `UserPromptSubmit` una entrada sin matcher, las dos con `"timeout": 2` y el comando:
  `[ -f "$HOME/.cache/claudoice/voice.lock" ] || exit 0; sh "${CLAUDE_PLUGIN_ROOT}/server/run-node.sh" "${CLAUDE_PLUGIN_ROOT}/server/narrate.mjs"`
- [ ] **Step 4: Compilar** — `npm run build` sin errores y `plugins/claude-code/server/narrate.mjs` generado.

### Task 7: Instrucciones de la conversación y versión 0.8.0

**Files:**
- Modify: `src/conversation/prompt.ts` (líneas 101 y 121–129, y una sección nueva)
- Modify: `package.json`, `package-lock.json` (versión `0.8.0`)
- Test: `test/agents/conversation.test.ts`

- [ ] **Step 1: Tests en `conversation.test.ts`**: el prompt generado contiene "Narración de los pasos" y "devuelve al momento", y ya no contiene "Al terminar de hablar, `speak` ya deja el micrófono escuchando".
- [ ] **Step 2: Cambiar el prompt.** En **Bucle**, sustituir la frase de la línea 101 que empieza por "Al terminar de hablar" por: "`speak` devuelve al momento y el audio suena mientras sigues; `listen` espera a que termine de sonar lo encolado y, con `listenAfter`, el micrófono queda escuchando y suena el aviso en cuanto callas: lo que el usuario diga desde entonces lo recoge tu siguiente `listen`." En **Avisos de trabajo largo**, añadir: "El aviso ya no te detiene: sigue trabajando en cuanto llames a `speak`." Añadir tras esa sección:
  ```
  ## Narración de los pasos

  Mientras la voz esté activa, el plugin dice en voz alta la descripción de cada comando y de cada agente que lances. Escríbela en español, en una frase corta que se pueda oír y que nombre el objetivo: "Mido cuánto tarda Whisper", no "Run stt_time.py" ni una ruta. Si llega otra cosa que decir, el paso viejo se descarta solo.
  ```
- [ ] **Step 3: Versión.** `0.8.0` en `package.json` y en la raíz de `package-lock.json`.
- [ ] **Step 4: Compilar** — `npm run build` regenera `plugins/claude-code/commands/converse.md` y pone `0.8.0` en `plugins/claude-code/.claude-plugin/plugin.json` y `plugins/claude-code/server/package.json`.

### Task 8: Pruebas a mano (las hace el usuario)

- [ ] Ejecutar `npm test`: todo en verde.
- [ ] Reinstalar el plugin, abrir `/claudoice:converse` y repetir la pregunta del streaming: la primera palabra suena en 2 s o menos desde `speak`.
- [ ] Escuchar el silencio entre frases. Si supera unos 300 ms y molesta, anotarlo para un cambio aparte (reproductor continuo).
- [ ] Pedir una tarea con varios comandos: se oyen los pasos y ninguno llega tarde.
- [ ] Escribir mientras suena una respuesta larga: termina la frase y calla.
- [ ] Con la voz en otra sesión, los comandos de esta no se narran.
- [ ] Sin conversación por voz, `time` de un comando sencillo no cambia respecto a 0.7.0.
