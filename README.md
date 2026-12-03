# Claudoice

Conversa por voz con Claude Code. Escribe `/claudoice:converse`, elige **Hablar** y:

1. El micrófono se abre, mide el ruido de la sala y suena un *tink*: ya te está escuchando. Habla todo lo que quieras; el *tink* no entra en la grabación.
2. Cuando haces una pausa de unos 2 segundos, se corta la grabación.
3. Whisper (local) la transcribe y Claude la recibe como si la hubieras escrito. El modelo se carga una vez al empezar la conversación y sigue cargado 5 minutos tras terminarla, por si la retomas.
4. Claude responde de forma **breve** y te lo dice con la voz de ElevenLabs.
5. En cuanto termina de hablar, el micrófono se vuelve a abrir.

Di **"salir"** o **"adiós"** para terminar (Esc siempre funciona). Si quieres una respuesta extensa, pídela: "dame más detalle". Mientras hablas también puedes escribir: Claude atiende el mensaje igual.

**Escribir y oír:** si hay mucho ruido pero llevas audífonos, elige **Escribir**. Tú escribes y Claude te responde en voz; no se abre el micrófono ni se carga Whisper. Si a mitad de la conversación puedes hablar, díselo por escrito ("ya puedo hablar") y vuelve a escucharte; al revés, "voy a escribir".

Cuando Claude necesita que decidas algo, te lee la pregunta con opciones numeradas ("Uno, Whisper local: gratis. Dos, ElevenLabs…"). Contesta como quieras: "la dos", "la primera", "la de ElevenLabs", "repite" o una respuesta libre.

**Varios chats:** solo uno puede tener la voz. Si lanzas `/claudoice:converse` en un chat mientras otro la usa, Claude te pregunta por texto si quieres pausarla allí; si aceptas, el otro chat se detiene al instante y te avisa por texto. Para retomarla allí, vuelve a escribir `/claudoice:converse` en ese chat. Decir "salir" o cerrar el chat la libera.

STT y TTS son intercambiables: ver [docs/ADAPTERS.md](docs/ADAPTERS.md).

## Compatibilidad con otros agentes

El motor de voz y el servidor MCP son reutilizables. La integración instalada sigue siendo la de **Claude Code**; hay perfiles de presentación para **OpenCode** y **MCP genérico**, y el flujo de conversación se publica también como prompt MCP `converse`. OpenCode cuenta además con un plugin TUI nativo que aísla la voz por `sessionID` y pausa el micrófono mientras escribe.

Estado y puntos de extensión: [docs/AGENT_INTEGRATIONS.md](docs/AGENT_INTEGRATIONS.md).

## Requisitos

Con el plugin de Claude Code, `/claudoice:setup` instala todo esto por ti: solo necesitas macOS y [Homebrew](https://brew.sh) (si no lo tienes, el setup te dice cómo instalarlo).

- macOS (usa `avfoundation` para el micrófono y `afplay` para el audio)
- Node.js ≥ 22
- `brew install ffmpeg whisper-cpp`
- Una API key de ElevenLabs (o usa `CLAUDOICE_TTS=macos-say`, `kokoro`, `f5tts` o `qwen3tts`, gratis)
- Para `kokoro`: un `.venv` de Python 3.10–3.12 con `kokoro soundfile`, y `brew install espeak-ng`
- Para `f5tts` (habla con la voz de un audio de referencia): un `.venv` de Python 3.12 con `f5-tts soundfile`
- Para `qwen3tts` (también clona una voz, más natural; solo Mac con Apple Silicon): un `.venv` de Python 3.12 con `mlx-audio soundfile`

### Clonar una voz (`f5tts`, `qwen3tts`)

Claudoice **no trae ninguna voz de referencia**: cada quien usa la suya. Graba 5–12 s de tu voz (una sola persona, sin música ni ruido), guárdala como `voices/ref_5s.wav` en la carpeta de datos (o `src/voices_references/` en el repo) y escribe en `ref_5s.txt` lo que dices, palabra por palabra. Solo puedes usar la voz de otra persona si te ha dado permiso.

Antes de clonarla, Claudoice le quita el ruido de fondo (zumbidos, siseo, golpes de aire en el micrófono) con ffmpeg y RNNoise: si no, el modelo copia el ruido junto con la voz y lo repite en cada frase. Tu archivo no se toca; la copia limpia se guarda en `~/.cache/claudoice/voices/` y se rehace si cambias el audio. Para usarlo tal cual, pon `CLAUDOICE_CLEAN_REF_AUDIO=false`.

Los audios de referencia no se suben nunca a git: `.gitignore` los excluye y el plugin empaquetado no los incluye.

## Instalación en Claude Code

En Claude Code:

```
/plugin marketplace add ZapatoProgramming/claudoice
/plugin install claudoice@claudoice
```

Después escribe `/claudoice:setup` (o pídele a Claude **"configura Claudoice"**): comprueba lo que falta, te ayuda a elegir la voz, instala Node, `ffmpeg`, `whisper-cpp` y lo que pida esa voz, descarga el modelo de Whisper y escribe la configuración. Te pide permiso una vez, antes de instalar o descargar nada. Si no tienes Homebrew, es lo único que tendrás que hacer fuera de Claude Code: su instalador pide tu contraseña de administrador.

Cuando termine, escribe `/claudoice:converse`. No hace falta reiniciar Claude Code: el servidor relee la configuración al empezar cada conversación por voz. La primera vez, macOS te pedirá permiso de micrófono para tu app de terminal.

El plugin ya trae el servidor compilado, sin `npm install`. Tu configuración vive fuera de él, en `~/.claude/plugins/data/claudoice-claudoice/`: `.env`, el `.venv` de los TTS de Python y `voices/` para F5-TTS. Así sobrevive a las actualizaciones (`/plugin marketplace update claudoice`).

## Instalación desde el código

```sh
npm install
npm run build
npm run download-model        # ggml-large-v3-turbo (1,6 GB) y Silero VAD en ~/.cache/claudoice
cp .env.example .env          # y pon tu ELEVENLABS_API_KEY
python3.12 -m venv .venv      # solo para kokoro o f5tts; luego .venv/bin/pip install kokoro soundfile (o f5-tts soundfile)
```

Desde el código, `.env`, `.venv` y `src/voices_references/` van en la raíz del repo.

### Claude Code: cargar el plugin desde esta carpeta

```sh
claude --plugin-dir /ruta/a/Claudoice/plugins/claude-code
```

`npm run build` regenera `plugins/claude-code/server/`: el servidor MCP y los hooks empaquetados con sus dependencias, más los scripts de Python. Commitea ese resultado para que la instalación desde GitHub lo reciba. Con `--plugin-dir`, la configuración no se lee de la raíz del repo sino de `~/.claude/plugins/data/claudoice-inline/`.

### Claude Code: permisos

El comando concede sus herramientas de voz durante la conversación. Si aun así Claude Code te pide permiso en cada vuelta, añade a `~/.claude/settings.json`:

```json
{
  "permissions": {
    "allow": [
      "mcp__plugin_claudoice_claudoice__start_voice",
      "mcp__plugin_claudoice_claudoice__end_voice",
      "mcp__plugin_claudoice_claudoice__listen",
      "mcp__plugin_claudoice_claudoice__speak",
      "mcp__plugin_claudoice_claudoice__ask"
    ]
  }
}
```

La primera vez, macOS pedirá permiso de micrófono para tu app de terminal.

> Si durante la conversación Claude usa herramientas que requieren aprobación (editar archivos, Bash…), la voz se pausa hasta que las apruebes con el teclado.

### OpenCode: conectar por MCP

Después de completar la instalación y compilar Claudoice, registra el servidor desde el proyecto donde vas a usarlo:

```sh
opencode mcp add claudoice \
  --env CLAUDOICE_AGENT=opencode \
  -- node /ruta/a/Claudoice/dist/main.js
```

Sustituye `/ruta/a/Claudoice` por la carpeta de esta instalación. Si `node` no está en el `PATH` de OpenCode, usa también la ruta absoluta de su ejecutable. El comando guarda la entrada en la configuración del proyecto; comprueba la conexión con `opencode mcp list`.

Configura STT/TTS en el `.env` de esa carpeta, o mediante las variables de entorno del servidor. El `.env` no se busca en el proyecto desde el que abres OpenCode. Las variables ya definidas tienen prioridad.

Para una escucha de hasta 100 segundos y preguntas con varios intentos, aumenta el `timeout` del servidor a `900000` milisegundos en `opencode.json`. Si no quieres aprobar las herramientas de voz en cada vuelta, permite también `claudoice_start_voice`, `claudoice_end_voice`, `claudoice_listen`, `claudoice_speak` y `claudoice_ask` en la sección `permission`.

Cierra y vuelve a abrir OpenCode después de registrar el servidor o recompilar Claudoice. En el chat escribe **`/claudoice:converse`**. OpenCode publica el prompt MCP `converse` con el nombre del servidor como prefijo.

`timeout` está en milisegundos; los permisos del resto de herramientas siguen la configuración del proyecto.

### OpenCode: plugin TUI nativo

El plugin nativo integra la voz con el editor de OpenCode: cada conversación tiene su propio proceso de voz, la transcripción se envía como un mensaje normal y la respuesta del asistente se lee al terminar. Mientras el cuadro de entrada contiene un borrador, el micrófono se cierra; al enviarlo, el plugin deja que OpenCode responda y vuelve a escuchar cuando termina.

Después de `npm run build`, instala el plugin local desde el proyecto donde vas a usarlo:

```sh
opencode plugin /ruta/a/Claudoice
```

OpenCode detecta la exportación `./tui` del paquete y guarda el plugin en `.opencode/tui.json`. Sustituye `/ruta/a/Claudoice` por la carpeta de esta instalación. Si OpenCode no encuentra Node en su propio `PATH`, añade `nodeBinary` a la entrada generada. Reinicia OpenCode después de instalar o recompilar. En el chat, `/claudoice` o `/claudoice:converse` activa y desactiva el modo; `/claudoice-stop` lo termina explícitamente. El servidor MCP del apartado anterior sigue disponible para hosts que no admitan plugins TUI.

### Escribir y hablar

En el plugin TUI nativo, escribir en el cuadro pausa el micrófono sin liberar la reserva; el mensaje escrito conserva el comportamiento normal de OpenCode. La conexión MCP independiente no recibe los cambios del borrador, así que su flujo sigue dependiendo del prompt `converse` y de las transcripciones que muestra el asistente.

## Configuración (`.env`)

El `.env` está en `~/.claude/plugins/data/claudoice-claudoice/` con el plugin instalado, y en la raíz del repo si lo ejecutas desde el código. Las variables del shell tienen prioridad. El servidor lo relee al empezar cada conversación por voz (`start_voice`): un cambio vale en la siguiente, sin reiniciar nada.

| Variable | Por defecto | Qué hace |
|---|---|---|
| `CLAUDOICE_AGENT` | `generic` (`claude-code` en el plugin) | Perfil del host: `generic`, `claude-code` u `opencode` |
| `CLAUDOICE_PROJECT_DIR` | directorio del host o cwd | Proyecto que aparece en la reserva de voz; tiene prioridad sobre `CLAUDE_PROJECT_DIR`, que solo se lee con el perfil `claude-code` |
| `CLAUDOICE_STT` | `whisper-cpp` | Proveedor de voz→texto |
| `CLAUDOICE_TTS` | `elevenlabs` | Proveedor de texto→voz (`elevenlabs`, `macos-say`, `kokoro`, `f5tts`, `qwen3tts`) |
| `CLAUDOICE_LANGUAGE` | `es` | Idioma para el STT |
| `CLAUDOICE_SILENCE_MS` | `2000` | Silencio que da por terminada tu frase |
| `CLAUDOICE_MIC_DEVICE` | `ask` | `ask`: si hay varios micrófonos, Claude pregunta cuál usar al empezar cada conversación (recomienda el último elegido, que se recuerda en `~/.cache/claudoice/microphone`) y vuelve a preguntar si el elegido se desconecta. Para fijarlo sin preguntar, un dispositivo avfoundation: `:default` sigue al de Ajustes del Sistema; un nombre (`:Micrófono de MacBook Air`) o un índice (`:1`) lo fijan. Lista: `ffmpeg -f avfoundation -list_devices true -i ""` |
| `CLAUDOICE_CUE` | Tink.aiff | Sonido que indica que el micro ya escucha, o `none` |
| `CLAUDOICE_KEEP_WARM_MINUTES` | `5` | Minutos que el modelo sigue cargado tras terminar la voz (`0` = descargarlo al momento). También se descarga tras ese tiempo sin usar la voz aunque no se haya terminado (mínimo 1 min). Si otro chat toma la voz, se descarga enseguida |
| `WHISPER_SERVER_BIN` | `whisper-server` | Ejecutable de whisper.cpp que mantiene el modelo cargado |
| `WHISPER_MODEL` | `~/.cache/claudoice/ggml-large-v3-turbo.bin` | Modelo ggml |
| `WHISPER_VAD_MODEL` | `~/.cache/claudoice/ggml-silero-v6.2.0.bin` (si existe) | Modelo Silero VAD: descarta el audio sin voz antes de transcribirlo |
| `WHISPER_PROMPT` | — | Vocabulario de ayuda (nombres de tu proyecto) |
| `ELEVENLABS_API_KEY` | — | Obligatoria con `elevenlabs` |
| `ELEVENLABS_VOICE_ID` | `JBFqnCBsd6RMkjVDRZzb` | Voz |
| `ELEVENLABS_MODEL_ID` | `eleven_multilingual_v2` | Modelo |
| `SAY_VOICE` | `Paulina` | Voz de `macos-say` (`say -v '?'`) |
| `KOKORO_PYTHON` | `.venv/bin/python` de la configuración | Python con `kokoro` y `soundfile` que ejecuta `scripts/kokoro-server.py` |
| `KOKORO_VOICE` | `em_santa` | Voz (`ef_dora`, `em_alex`, `em_santa` en español; `af_heart`, `bf_emma`… en inglés) |
| `KOKORO_LANG` | primera letra de `KOKORO_VOICE` | Idioma de Kokoro (`e` español, `a` inglés americano, `b` británico…); solo para forzar otro |
| `KOKORO_SPEED` | `1` | Velocidad; por debajo de 1 suena más pausada |
| `CLAUDOICE_CLEAN_REF_AUDIO` | `true` | Quitar el ruido de fondo de la voz de referencia antes de clonarla (`f5tts` y `qwen3tts`) |
| `F5TTS_PYTHON` | `.venv/bin/python` de la configuración | Python con `f5-tts` que ejecuta `scripts/f5tts-server.py` |
| `F5TTS_REF_AUDIO` | `voices/ref_5s.wav` (plugin) o `src/voices_references/ref_5s.wav` (repo) | Audio de la voz a clonar (5–12 s, una sola voz, sin ruido) |
| `F5TTS_REF_TEXT` | `voices/ref_5s.txt` (plugin) o `src/voices_references/ref_5s.txt` (repo) | Archivo con la transcripción exacta de ese audio |
| `F5TTS_CHECKPOINT` | `hf://jpgallegoar/F5-Spanish/model_1250000.safetensors` | Checkpoint (ruta local o `hf://…`) |
| `F5TTS_VOCAB` | `hf://jpgallegoar/F5-Spanish/vocab.txt` | Vocabulario del checkpoint |
| `F5TTS_MODEL` | `F5TTS_Base` | Arquitectura del checkpoint |
| `F5TTS_SPEED` | `1` | Velocidad |
| `F5TTS_NFE_STEP` | `16` | Pasos de inferencia; `32` es algo más natural y casi el doble de lento |
| `F5TTS_SEED` | `1234` | Semilla fija: el timbre no cambia entre frases |
| `QWEN3TTS_PYTHON` | `.venv/bin/python` de la configuración | Python con `mlx-audio` que ejecuta `scripts/qwen3tts-server.py` |
| `QWEN3TTS_REF_AUDIO` | el mismo que `F5TTS_REF_AUDIO` | Audio de la voz a clonar (5–12 s, una sola voz, sin ruido): la tuya o una que tengas permiso para usar |
| `QWEN3TTS_REF_TEXT` | el mismo que `F5TTS_REF_TEXT` | Archivo con la transcripción exacta de ese audio |
| `QWEN3TTS_MODEL` | `mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit` | Modelo Base de mlx-community (solo los Base clonan). `…-bf16` suena casi igual y no llega a tiempo real |
| `QWEN3TTS_LANGUAGE` | `spanish` | Idioma (`spanish`, `english`…) o `auto` |
| `QWEN3TTS_TEMPERATURE` | `0.9` | Más baja, más estable entre frases; más alta, más expresiva |

## Solución de problemas

- **`plugin:claudoice:claudoice` no conecta en `/mcp`**: casi siempre falta Node.js 22 o superior; el log del servidor lo dice. Escribe `/claudoice:setup` y, cuando termine, reconéctalo en `/mcp`.
- **`[MIC_UNAVAILABLE] … silencio absoluto`**: el error dice de qué entrada está grabando y cuáles hay. Si no es la que esperabas, elige otra al empezar la conversación (con `CLAUDOICE_MIC_DEVICE=ask`), cámbiala en Ajustes del Sistema → Sonido → Entrada o fija `CLAUDOICE_MIC_DEVICE`; un dispositivo virtual como el de Teams o OBS entrega silencio digital. Si la entrada es la correcta, da permiso de micrófono a tu terminal en Ajustes del Sistema → Privacidad y seguridad → Micrófono y reiníciala.
- **`[MIC_UNAVAILABLE] … dejó de enviar audio`**: el micrófono no entregó audio en 5 s, casi siempre porque se desconectó. Con `CLAUDOICE_MIC_DEVICE=ask`, Claude pregunta por otro sin cortar la conversación.
- **`[MODEL_MISSING]`**: `/claudoice:setup`, o `npm run download-model` desde el código.
- **Transcribe frases que no dijiste** ("Subtítulos por Amara.org", "La Iglesia de Jesucristo…"): Whisper recibió audio sin voz. Ejecuta `npm run download-model` para descargar el modelo de VAD y reinicia la conversación.
- **Nunca detecta que terminaste**: hay mucho ruido de fondo; baja `CLAUDOICE_SILENCE_MS` o usa unos auriculares con micro.
- **`[CONFIG_INVALID] Falta ELEVENLABS_API_KEY`**: aún no configuraste la voz. Escribe `/claudoice:setup`, o rellena `.env` o usa `CLAUDOICE_TTS=macos-say`.
- **`kokoro-server se cerró al arrancar`**: el mensaje trae el final del error de Python. Lo habitual es `No module named 'kokoro'` (instálalo en el `.venv` o apunta `KOKORO_PYTHON` al Python correcto) o una voz inexistente en `KOKORO_VOICE`.
- **`kokoro-server no terminó de cargar el modelo`** la primera vez: la descarga (~313 MB) no cupo en los 2 minutos de arranque. Descárgalo antes con `<python del .venv> scripts/kokoro-server.py --download-only --voice <tu voz>` (en el plugin, `server/scripts/`).
- **`f5tts-server no terminó de cargar el modelo`**: la primera vez descarga ~1,4 GB. Descárgalo antes con `<python del .venv> scripts/f5tts-server.py --download-only` (en el plugin, `server/scripts/`).
- **`qwen3tts-server no terminó de cargar el modelo`** la primera vez: la descarga (~2 GB) no cupo en los 5 minutos de arranque. Descárgalo antes con `<python del .venv> scripts/qwen3tts-server.py --download-only` (en el plugin, `server/scripts/`). `qwen3tts` necesita un Mac con Apple Silicon.
- **`f5tts` suena lento**: baja `F5TTS_NFE_STEP` a `16`. Si la voz suena rara o se come palabras, revisa que `F5TTS_REF_TEXT` sea exactamente lo que se oye en el audio de referencia.

## Desarrollo

```sh
npm run build       # compila a dist/, genera el comando de Claude Code y empaqueta plugins/claude-code/server
npm run typecheck   # tipos de src y test
npm test            # vitest
```

Arquitectura: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

El texto de conversación se edita en `src/conversation/prompt.ts`. `plugins/claude-code/commands/converse.md` se genera durante el build: contiene ese mismo flujo con los permisos y la presentación de Claude Code.
