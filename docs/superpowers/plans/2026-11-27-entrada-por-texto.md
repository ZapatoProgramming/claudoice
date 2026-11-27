# Conversar escribiendo — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/claudoice:converse` pregunta si el usuario va a hablar o a escribir; al escribir, Claude responde en voz sin abrir el micrófono ni cargar Whisper.

**Architecture:** `start_voice` recibe `input` y la sesión reutiliza su modo texto (`setInputMode`). Los recursos se separan en los de entrada (STT, solo en voz) y los de siempre (TTS). El prompt de `converse` añade la pregunta del modo, un bucle por escrito y el cambio de modo.

**Tech Stack:** TypeScript, zod, MCP SDK, vitest.

**Spec:** `docs/superpowers/specs/2026-11-27-entrada-por-texto-design.md`

## Global Constraints

- El usuario ejecuta los tests (`npm test`); el implementador los escribe y no los ejecuta. Compilar (`npm run build`) sí.
- No hacer commits salvo que el usuario lo pida.
- Sin `input`, `start` no cambia el modo (compatibilidad con OpenCode y `set_input_mode`).
- Textos y comentarios en español, con el estilo de los existentes.
- Subir la versión del plugin (`plugins/claude-code/.claude-plugin/plugin.json` y lo que la lea) al publicar.

## Review Focus

- `speak` con `listenAfter` por defecto (`true`) en modo texto: ni arma el micrófono ni suena la señal.
- Tras la liberación por inactividad en modo texto, el siguiente `speak` prepara el TTS y no Whisper.
- Cambiar el `.env` en modo texto: la sesión recompuesta sigue en texto (`ReloadableSession` recuerda el `input` de `start`).
- Volver a voz con varios micrófonos devuelve `chooseMicrophone`; con uno solo, lo abre.
- Un `start({ input: 'text' })` que devuelve `busy` no cambia el modo de esta sesión.

---

### Task 1: Modo de entrada en `start` y recursos de entrada

**Files:**
- Modify: `src/core/voice-session.ts` (`StartResult` cercano, `VoiceSession.start`, `VoiceSessionOptions`, `warmUpResources`, `releaseResources`, `start`)
- Modify: `src/core/reloadable-session.ts` (`start`)
- Modify: `src/main.ts:99` (`resources: [tts]`, `inputResources: [stt]`)
- Test: `test/core/voice-session.test.ts`, `test/core/reloadable-session.test.ts`

**Interfaces:**
- Produces: `export interface StartOptions { readonly takeover?: boolean; readonly input?: InputMode }`; `VoiceSession.start(options?: StartOptions): Promise<StartResult>`; `VoiceSessionOptions.inputResources?: readonly VoiceResource[]` (solo para escuchar: no se preparan en modo texto; se liberan con el resto).

- [ ] **Step 1: Tests en `voice-session.test.ts`** (el helper `setup` acepta también `inputResources` por chat):
  - `start({ input: 'text' })` con varios micrófonos → `{ status: 'started' }` sin `chooseMicrophone`; `log` vacío (no abre).
  - En modo texto, `speak({ text: 'Hola' })` no arma el micrófono (`log` sin `arm`) y `listen()` → `{ status: 'input_paused' }`.
  - `start({ input: 'text' })` prepara `resources` y no `inputResources` (`warmUp` de 1 y 0 llamadas).
  - Tras liberar por inactividad en modo texto, `speak` vuelve a preparar solo `resources`.
  - `start({ input: 'text' })` y después `start({ input: 'voice' })` con dos micrófonos → `chooseMicrophone`; con uno → `log` termina en `open MacBook Air`; `inputResources` preparados.
  - `start()` sin `input` tras `setInputMode('text')` sigue en texto (`listen` → `input_paused`).
  - Con otro chat dueño, `start({ input: 'text' })` → `busy` y el modo de esta sesión no cambia.
- [ ] **Step 2: Test en `reloadable-session.test.ts`**: tras `start({ input: 'text' })`, si `changed()` pasa a `true`, el siguiente `start()` recompone y llama a `setInputMode('text')` en la sesión nueva.
- [ ] **Step 3: Implementar.** En `start`: tras adquirir la reserva, `if (input) await setInputMode(input)`; en modo texto, devolver `started` sin `microphone.begin()` ni `listen.open`. `warmUpResources` prepara `resources` y, solo si `inputMode === 'voice'`, `inputResources`; `releaseResources` y las comprobaciones de `resources.length` usan ambas listas. En `ReloadableSession.start`, `if (startOptions?.input) inputMode = startOptions.input` antes de recomponer.
- [ ] **Step 4: Compilar** — `npm run build` sin errores de tipos. Tests: los ejecuta el usuario.

### Task 2: `start_voice` acepta `input`

**Files:**
- Modify: `src/mcp/schemas.ts:52` (`startVoiceInputShape`), `src/mcp/server.ts` (registro de `start_voice`), `src/conversation/prompt.ts` (`createServerInstructions`)
- Test: `test/mcp/server.test.ts`

**Interfaces:**
- Consumes: `StartOptions` (Task 1).
- Produces: herramienta `start_voice` con `input?: 'voice' | 'text'`.

- [ ] **Step 1: Tests**: `start_voice` con `{ input: 'text' }` llama a `session.start({ input: 'text' })`; con `{ takeover: true }` sigue llamando a `session.start({ takeover: true })` (sin clave `input`); `{ input: 'teclado' }` devuelve error de validación.
- [ ] **Step 2: Implementar.** Schema: `input: z.enum(['voice', 'text']).optional().describe('text si el usuario va a escribir en lugar de hablar: no se abre el micrófono y speak sigue disponible. voice vuelve a escuchar.')`. El servidor pasa solo las claves definidas. La descripción de `start_voice` y las instrucciones del servidor mencionan que con `input: "text"` no se pide micrófono ni se usan `listen`/`ask`.
- [ ] **Step 3: Compilar.** Tests: los ejecuta el usuario.

### Task 3: El prompt pregunta el modo y conversa por escrito

**Files:**
- Modify: `src/conversation/prompt.ts` (`createConversationPrompt`)
- Generated: `plugins/claude-code/commands/converse.md`, `plugins/claude-code/server/claudoice.mjs` (con `npm run build`)
- Modify: versión del plugin; `README.md` (una línea sobre el modo escritura)
- Test: `test/agents/conversation.test.ts`

- [ ] **Step 1: Tests**: el comando de Claude Code contiene `## Modo de entrada`, `¿Va a hablar o solo a escribir?`, `input: "text"`, `## Bucle por escrito` y `## Cambiar de modo`; en el bucle por escrito, `listenAfter: false` y "termina el turno".
- [ ] **Step 2: Implementar las secciones** (copia exacta a criterio del implementador, con el tono del resto):
  - **Modo de entrada** (antes de **Inicio**): preguntar con el selector del host "¿Va a hablar o solo a escribir?", opciones "Hablar" (recomendada) y "Escribir" ("Le respondo en voz, sin micrófono"). Sin selector, opciones numeradas por texto.
  - **Inicio**: `start_voice` con `input: "voice"` o `"text"`, también en el `takeover`. Con `"text"`, ir a **Saludo** sin **Micrófono** y después a **Bucle por escrito**.
  - **Bucle por escrito**: responder cada mensaje escrito por texto y con `speak` (`listenAfter: false`) y terminar el turno; no llamar a `listen` ni a `ask`; preguntas con el selector del host; avisos de trabajo largo, **Salida** (si escribe que quiere terminar) y **Pausa** igual.
  - **Cambiar de modo**: "ya puedo hablar" → `start_voice` con `input: "voice"`, **Micrófono** si trae `chooseMicrophone`, y **Bucle**; "voy a escribir" en el bucle de voz → `start_voice` con `input: "text"` y **Bucle por escrito**.
- [ ] **Step 3: `npm run build`** regenera el comando y el bundle; subir la versión del plugin.
- [ ] **Step 4: Probar en vivo** con `/claudoice:converse` eligiendo "Escribir" (lo decide el usuario). Tests: los ejecuta el usuario.
