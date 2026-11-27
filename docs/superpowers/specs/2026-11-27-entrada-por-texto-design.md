# Conversar escribiendo: el usuario escribe y Claude responde en voz

## Por qué

En una habitación con mucho ruido el micrófono no sirve, pero el usuario lleva audífonos y quiere seguir oyendo las
respuestas. Hoy `/claudoice:converse` siempre pregunta por el micrófono y abre la escucha, aunque el usuario vaya a
escribir todo.

## Objetivos

- Al empezar, antes del micrófono, preguntar: "¿Va a hablar o solo a escribir?".
- **Hablar**: exactamente lo de hoy (micrófono, bucle con `listen` y, además, poder escribir en cualquier momento).
- **Escribir**: no se pregunta por el micrófono, no se abre, no suena la señal y no se carga Whisper. Claude responde
  por texto como `**Claude:**` y en voz con `speak`, y después termina el turno para que el usuario escriba como
  siempre.
- Cambiar de modo a mitad: si el usuario dice que ya puede hablar (o que va a escribir), se cambia sin salir de la
  conversación.

## No objetivos

- Elegir el modo con un argumento del comando (`/claudoice:converse texto`).
- Detectar el ruido de la habitación.
- Cambiar el modo nativo de OpenCode (su TUI ya alterna voz y texto con `set_input_mode`).

## Enfoques

1. **Solo instrucciones**: el prompt pregunta el modo y, en modo escritura, pide no llamar a `listen` y usar
   `speak` con `listenAfter: false`. Mínimo, pero un despiste del modelo abre el micrófono y hace sonar la señal.
2. **Instrucciones y modo en el servidor (elegido)**: `start_voice` recibe el modo y activa el modo texto que la
   sesión ya tiene (`setInputMode('text')`). El servidor garantiza que no se abre el micrófono ni se carga Whisper,
   aunque el modelo se equivoque.
3. **Bucle esperando lo escrito**: `listen` sin micrófono, solo pendiente del transcript. Descartado: depende de un
   formato interno de Claude Code y, si deja de detectarse, cada mensaje tarda hasta 90 s en llegar.

El usuario eligió el 2.

## Diseño

**Servidor**

- `start_voice` acepta `input: "voice" | "text"` (opcional). Sin `input`, el modo no cambia: la sesión empieza en voz,
  como hoy. El modo escritura que pide `start` es distinto del de `set_input_mode` (OpenCode): ese solo pausa la
  escucha mientras se escribe y `start` sigue preguntando por el micrófono y preparando el STT.
- `end_voice` termina el modo escritura: la siguiente conversación empieza en voz salvo que vuelva a pedir texto.
- Al pasar de voz a escritura se libera el STT.
- Con `"text"`: la sesión pasa a modo texto, no llama a `microphone.begin()` (no devuelve `chooseMicrophone`), no abre
  el micrófono y solo prepara los recursos de salida (TTS). `speak` ya no arma el micrófono en modo texto (`micReady`).
  `listen` y `ask` devuelven `input_paused`, como hoy en modo texto.
- Con `"voice"` sobre una sesión en modo texto: vuelve a voz, hace lo de hoy (`begin()`, `chooseMicrophone` si hay
  varios) y prepara también el STT.
- Los recursos se separan en dos grupos: los de entrada (STT), que solo se preparan en modo voz, y los de salida
  (TTS), que se preparan siempre. Se liberan todos igual que hoy. En `main.ts`: entrada `[stt]`, salida `[tts]`.
- `ReloadableSession` ya conserva el modo al recomponer la sesión tras cambiar el `.env`.

**Instrucciones (`src/conversation/prompt.ts`)**

- **Inicio**: antes de `start_voice`, preguntar "¿Va a hablar o solo a escribir?" con el selector del host
  (opciones "Hablar" y "Escribir": "Le respondo en voz, sin micrófono"). Después `start_voice` con ese `input`
  (también en el `takeover`).
- **Bucle por escrito** (sección nueva): atender cada mensaje escrito, responder por texto y con `speak`
  (`listenAfter: false`) y terminar el turno. No llamar a `listen` ni a `ask`. Para preguntas al usuario, el selector
  del host. Siguen valiendo los avisos de trabajo largo, la salida (si escribe que quiere terminar) y la pausa.
- **Cambiar de modo**: si pide hablar, `start_voice` con `input: "voice"`, ir a **Micrófono** si hace falta y entrar
  en el bucle de voz. Si en el bucle de voz dice que va a escribir, `start_voice` con `input: "text"` y pasar al bucle
  por escrito.
- Las instrucciones del servidor MCP (`server.ts`) mencionan el modo escritura.

**Decisiones del constructor (Claude), no del usuario**

- La pregunta del modo va antes de `start_voice`, no después: el modo decide si se abre el micrófono al reservar.
  Si la voz está ocupada y el usuario no la toma, se hizo una pregunta de más; se acepta.
- En modo escritura, las preguntas usan el selector del host: no hay bucle de voz que bloquear.
- Entre mensajes escritos no hay operaciones de voz: tras el margen de inactividad
  (`CLAUDOICE_KEEP_WARM_MINUTES`, al menos el de por defecto) el TTS se descarga y la siguiente respuesta tarda más
  en sonar. Se acepta por ahora.

## Pruebas (las ejecuta el usuario)

- `voice-session`: `start({ input: 'text' })` no devuelve `chooseMicrophone`, no abre el micrófono y solo prepara el
  TTS; `speak` no arma el micrófono; `listen` devuelve `input_paused`; volver con `start({ input: 'voice' })`
  devuelve `chooseMicrophone` y prepara el STT.
- `mcp/server`: `start_voice` acepta `input` y rechaza otros valores.
- `prompt`: el prompt generado incluye la pregunta del modo y el bucle por escrito.
