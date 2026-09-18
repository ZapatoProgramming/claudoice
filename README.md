# Claudoice

Conversa por voz con Claude Code. Escribe `/claudoice:converse` y:

1. El micrófono se abre, mide el ruido de la sala y suena un *tink*: ya te está escuchando. Habla todo lo que quieras; el *tink* no entra en la grabación.
2. Cuando haces una pausa de unos 2 segundos, se corta la grabación.
3. Whisper (local) la transcribe y Claude la recibe como si la hubieras escrito. El modelo se carga una vez al empezar la conversación y sigue cargado 5 minutos tras terminarla, por si la retomas.
4. Claude responde de forma **breve** y te lo dice con la voz de ElevenLabs.
5. En cuanto termina de hablar, el micrófono se vuelve a abrir.

Di **"salir"** o **"adiós"** para terminar (Esc siempre funciona). Si quieres una respuesta extensa, pídela: "dame más detalle".

Cuando Claude necesita que decidas algo, te lee la pregunta con opciones numeradas ("Uno, Whisper local: gratis. Dos, ElevenLabs…"). Contesta como quieras: "la dos", "la primera", "la de ElevenLabs", "repite" o una respuesta libre.

**Varios chats:** solo uno puede tener la voz. Si lanzas `/claudoice:converse` en un chat mientras otro la usa, Claude te pregunta por texto si quieres pausarla allí; si aceptas, el otro chat se detiene al instante y te avisa por texto. Para retomarla allí, vuelve a escribir `/claudoice:converse` en ese chat. Decir "salir" o cerrar el chat la libera.

STT y TTS son intercambiables: ver [docs/ADAPTERS.md](docs/ADAPTERS.md).

## Requisitos

- macOS (usa `avfoundation` para el micrófono y `afplay` para el audio)
- Node.js ≥ 22
- `brew install ffmpeg whisper-cpp`
- Una API key de ElevenLabs (o usa `CLAUDOICE_TTS=macos-say`, `kokoro` o `f5tts`, gratis)
- Para `kokoro`: `python3 -m venv .venv && .venv/bin/pip install kokoro soundfile` y `brew install espeak-ng`
- Para `f5tts` (habla con la voz de `src/voices_references/`): `.venv/bin/pip install f5-tts soundfile` y, para no esperar a la descarga (~1,4 GB) en la primera frase, `.venv/bin/python scripts/f5tts-server.py --download-only`

## Instalación

```sh
npm install
npm run build
npm run download-model        # ggml-large-v3-turbo (1,6 GB) y Silero VAD en ~/.cache/claudoice
cp .env.example .env          # y pon tu ELEVENLABS_API_KEY
```

### Cargar el plugin

Para desarrollo (usa el código de esta carpeta directamente):

```sh
claude --plugin-dir /ruta/a/Claudoice
```

Instalación permanente desde el marketplace local incluido:

```sh
claude plugin marketplace add /ruta/a/Claudoice
claude plugin install claudoice@claudoice-local
```

Claude Code copia el plugin a `~/.claude/plugins/cache`: compila (`npm run build`) **antes** de instalar y reinstala tras cada cambio. El `.env` se lee desde la carpeta del plugin instalado; también puedes definir las variables en tu shell.

### Permisos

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

## Configuración (`.env`)

| Variable | Por defecto | Qué hace |
|---|---|---|
| `CLAUDOICE_STT` | `whisper-cpp` | Proveedor de voz→texto |
| `CLAUDOICE_TTS` | `elevenlabs` | Proveedor de texto→voz (`elevenlabs`, `macos-say`, `kokoro`, `f5tts`) |
| `CLAUDOICE_LANGUAGE` | `es` | Idioma para el STT |
| `CLAUDOICE_SILENCE_MS` | `2000` | Silencio que da por terminada tu frase |
| `CLAUDOICE_MIC_DEVICE` | `:0` | Micrófono avfoundation (`ffmpeg -f avfoundation -list_devices true -i ""`) |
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
| `KOKORO_PYTHON` | `.venv/bin/python` del proyecto | Python con `kokoro` y `soundfile` que ejecuta `scripts/kokoro-server.py` |
| `KOKORO_LANG` | `e` | Idioma de Kokoro (`e` español, `a` inglés americano, `b` británico…) |
| `KOKORO_VOICE` | `em_santa` | Voz (`ef_dora`, `em_alex`, `em_santa` en español) |
| `KOKORO_SPEED` | `1` | Velocidad; por debajo de 1 suena más pausada |
| `F5TTS_PYTHON` | `.venv/bin/python` del proyecto | Python con `f5-tts` que ejecuta `scripts/f5tts-server.py` |
| `F5TTS_REF_AUDIO` | `src/voices_references/ref_12s.wav` | Audio de la voz a clonar (5–12 s, una sola voz, sin ruido) |
| `F5TTS_REF_TEXT` | `src/voices_references/ref_12s.txt` | Archivo con la transcripción exacta de ese audio |
| `F5TTS_CHECKPOINT` | `hf://jpgallegoar/F5-Spanish/model_1250000.safetensors` | Checkpoint (ruta local o `hf://…`) |
| `F5TTS_VOCAB` | `hf://jpgallegoar/F5-Spanish/vocab.txt` | Vocabulario del checkpoint |
| `F5TTS_MODEL` | `F5TTS_Base` | Arquitectura del checkpoint |
| `F5TTS_SPEED` | `1` | Velocidad |
| `F5TTS_NFE_STEP` | `32` | Pasos de inferencia; `16` es bastante más rápido y algo menos natural |
| `F5TTS_SEED` | `1234` | Semilla fija: el timbre no cambia entre frases |

## Solución de problemas

- **`[MIC_UNAVAILABLE] … silencio absoluto`**: da permiso de micrófono a tu terminal en Ajustes del Sistema → Privacidad y seguridad → Micrófono, y reinicia la terminal.
- **`[MODEL_MISSING]`**: `npm run download-model`.
- **Transcribe frases que no dijiste** ("Subtítulos por Amara.org", "La Iglesia de Jesucristo…"): Whisper recibió audio sin voz. Ejecuta `npm run download-model` para descargar el modelo de VAD y reinicia la conversación.
- **Nunca detecta que terminaste**: hay mucho ruido de fondo; baja `CLAUDOICE_SILENCE_MS` o usa unos auriculares con micro.
- **`[CONFIG_INVALID] Falta ELEVENLABS_API_KEY`**: rellena `.env` o usa `CLAUDOICE_TTS=macos-say`.
- **`kokoro-server se cerró al arrancar`**: el mensaje trae el final del error de Python. Lo habitual es `No module named 'kokoro'` (instálalo en el `.venv` o apunta `KOKORO_PYTHON` al Python correcto) o una voz inexistente en `KOKORO_VOICE`.
- **`f5tts-server no terminó de cargar el modelo`**: la primera vez descarga ~1,4 GB. Descárgalo antes con `.venv/bin/python scripts/f5tts-server.py --download-only`.
- **`f5tts` suena lento**: baja `F5TTS_NFE_STEP` a `16`. Si la voz suena rara o se come palabras, revisa que `F5TTS_REF_TEXT` sea exactamente lo que se oye en el audio de referencia.

## Desarrollo

```sh
npm run build       # compila a dist/
npm run typecheck   # tipos de src y test
npm test            # vitest
```

Arquitectura: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
