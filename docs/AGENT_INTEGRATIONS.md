# Integraciones de agentes

Aquí «agente» es el host que ejecuta la conversación (Claude Code, OpenCode u otro cliente), no el proveedor STT/TTS ni el modelo de lenguaje elegido en ese host.

## Estado

| Integración | Entrada | Transcripciones visibles | Identidad de voz |
|---|---|---|---|
| Claude Code | Plugin, `/claudoice:converse`, MCP stdio | Hook `PostToolUse` | Una sesión por proceso del plugin |
| OpenCode TUI | Plugin `./tui`, comandos `/claudoice` y `/claudoice:converse` | El plugin conserva el chat y lee las respuestas | Una sesión y un proceso de voz por `sessionID`; reserva global del dispositivo |
| OpenCode MCP | Perfil MCP `opencode` y prompt `converse` | El asistente las escribe | Una sesión por conexión MCP; sin aislamiento entre chats que compartan conexión |
| MCP genérico | Herramientas y prompt `converse` | El asistente las escribe | Una sesión por conexión MCP |

El motor permite reutilizar escucha, síntesis, preguntas, cancelación y reserva entre agentes. OpenCode puede usar el plugin TUI nativo cuando necesita conocer el `sessionID` y pausar el micrófono mientras el usuario escribe; el perfil MCP queda como integración genérica.

## Qué se separó

### Motor y transporte

`createVoiceSession` compone los casos de uso con una reserva. El adaptador `createVoiceMcpServer(session, options)` recibe esa sesión y publica las cinco herramientas:

- `start_voice`
- `end_voice`
- `listen`
- `speak`
- `ask`

Sus nombres MCP, argumentos y resultados no dependen del host. El cliente puede añadir prefijos al mostrarlas al modelo. `createVoiceServer(options)` conserva la API anterior como atajo de composición.

El plugin TUI nativo usa `VoiceSession` a través de un proceso MCP privado por conversación. Así conserva la composición existente y asigna la identidad del chat en el host, mientras la reserva de dispositivo sigue siendo global.

### Perfil del host

`src/agents/profile.ts` define `AgentProfile`:

- identidad y etiqueta del asistente;
- prefijo con el que el host expone las herramientas;
- comando para retomar la conversación, si existe;
- presentación de transcripciones por hook o por el asistente;
- variable propia del host para localizar el proyecto, si existe.

`CLAUDOICE_AGENT` selecciona `generic`, `claude-code` u `opencode`. El plugin de Claude Code fija su perfil en `plugins/claude-code/.mcp.json`, junto con `CLAUDOICE_DATA_DIR` (su carpeta de datos persistente, de donde lee `.env`, `.venv` y `voices/`); arrancar `dist/main.js` directamente usa `generic` por defecto. El perfil de OpenCode presupone que la entrada MCP se llama `claudoice`, de donde sale el prefijo `claudoice_`.

La API acepta también un `AgentProfile` propio, sin modificar el núcleo. Para seleccionarlo desde la CLI hay que registrarlo en `builtinAgents`.

`CLAUDOICE_PROJECT_DIR` tiene prioridad sobre la variable específica del host y el cwd. Las reservas mantienen la misma ruta global y muestran etiquetas como `Claude Code · proyecto` u `OpenCode · proyecto`.

### Un único flujo de conversación

`src/conversation/prompt.ts` contiene la personalidad, saludo, bucle, preguntas, avisos de trabajo, salida y pausa. Los perfiles cambian únicamente su presentación.

- **Claude Code:** `npm run build` genera `plugins/claude-code/commands/converse.md` mediante `src/agents/claude-code/command.ts`, con frontmatter y permisos propios del plugin. Hay que editar la fuente compartida, no el archivo generado.
- **MCP:** el servidor publica el prompt `converse`, con el argumento opcional `instructions`. Con el SDK actual se solicita como `getPrompt({ name: 'converse', arguments: {} })` si no hay instrucciones adicionales. Obtenerlo no reserva voz ni abre el micrófono. El cliente decide cómo ofrecerlo como comando o acción al usuario.
- **Otros transportes:** pueden llamar a `createConversationPrompt(profile, instructions)`.

El hook de Claude Code vive en `src/agents/claude-code/`. Las rutas anteriores de `src/hooks/` se conservan como entradas de compatibilidad.

### OpenCode TUI nativo

`src/agents/opencode/tui.ts` implementa el módulo `{ id: 'claudoice.voice', tui }` que OpenCode carga desde el subpath `./tui` del paquete o desde el archivo compilado listado en `tui.json`. El TUI conserva el editor nativo y solo coordina el audio:

- `/claudoice` y `/claudoice:converse` activan el modo en la sesión actual; `/claudoice-stop` lo detiene.
- `connectVoiceBridge` lanza un servidor MCP privado por conversación, con `CLAUDOICE_PROJECT_DIR` y `CLAUDOICE_AGENT=opencode` propios.
- `createNativeConversation` cambia entre `voice` y `text`, cancela una escucha cuando aparece un borrador y convierte cada transcripción en un envío normal del editor.
- Los eventos `session.status`, `message.updated`, `session.error` y `session.deleted` mantienen el ciclo de escucha, lectura y limpieza.

La exclusión del micrófono y del altavoz sigue siendo global: dos conversaciones pueden existir, pero solo una obtiene la reserva de Claudoice. El cambio de sesión detiene el controlador anterior antes de iniciar otro.

## Límites del transporte MCP compartido

El cliente MCP de OpenCode administra sus conexiones por instancia/proyecto y puede reutilizarlas entre conversaciones. El servidor de Claudoice no recibe automáticamente el `sessionID` de esas conversaciones.

Si dos chats usan la misma conexión, hoy se ven como un único dueño: `start_voice` no los distingue, `end_voice` afecta a la misma sesión y compartirían el audio armado para la siguiente escucha. Para ese caso usa el plugin TUI nativo.

El timeout de MCP debe cubrir la carga del modelo, una escucha de hasta 100 s, síntesis y varios intentos de `ask`. Aumentar el límite de escucha no resuelve un timeout del cliente.

La reserva sigue siendo exclusiva: admitir varios agentes no significa que varios deban escuchar y hablar simultáneamente con el mismo micrófono.

Referencias consultadas para el port:

- [MCP en OpenCode](https://opencode.ai/docs/mcp-servers/)
- [Comandos en OpenCode](https://opencode.ai/docs/commands/)
- [Ciclo de vida de sus clientes MCP](https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/mcp/index.ts)
- [Publicación de prompts MCP como comandos](https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/command/index.ts)

## Comprobaciones

Las pruebas relevantes son `test/agents/`, `test/core/native-conversation.test.ts`, `test/mcp/server.test.ts`, `test/hooks/transcript-echo.test.ts` y las existentes de `test/core/voice-session.test.ts`. Cubren presentación, contexto, coordinación nativa, protocolo, hook y exclusión de voz. La experiencia visual final sigue dependiendo de la versión de OpenCode y de los permisos de micrófono del sistema.
