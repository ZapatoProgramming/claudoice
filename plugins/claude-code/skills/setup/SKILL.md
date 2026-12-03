---
name: setup
description: Instala y configura Claudoice (conversación por voz) en este Mac — Node, ffmpeg, whisper-cpp, el modelo de Whisper, el proveedor de voz y su .env. Úsalo cuando el usuario pida instalar, configurar, preparar o reparar Claudoice o la voz, cambiar de voz o de proveedor (ElevenLabs, Kokoro, F5-TTS, Qwen3-TTS, la voz de macOS), cuando el servidor de Claudoice no conecte, o cuando una herramienta de Claudoice falle con MODEL_MISSING, CONFIG_INVALID, un binario que no encuentra o un servidor de Python que no arranca.
---

# Configurar Claudoice

Dos carpetas:

- **Plugin** — `${CLAUDE_PLUGIN_ROOT}`. Se reemplaza en cada actualización: no guardes nada aquí.
- **Datos** — `${CLAUDE_PLUGIN_DATA}`. Persiste: aquí van `.env`, `.venv/` y `voices/`.

Empieza cada comando con esta línea. Si una ruta te llega sin sustituir, usa `DATA="$HOME/.claude/plugins/data/claudoice-claudoice"`. El `PATH` añade Homebrew, que no estará en el de esta sesión si lo acabas de instalar:

```sh
DATA="${CLAUDE_PLUGIN_DATA}"; export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
```

El servidor de voz relee `$DATA/.env` al empezar cada conversación por voz: no hace falta reiniciar nada después de cambiarlo. Las variables del shell tienen prioridad.

Agrupa las preguntas y los permisos: el usuario solo debería tener que elegir la voz y aprobar una vez lo que se instala.

## 0. Comprobar

Claudoice solo funciona en macOS (micrófono con `avfoundation`, audio con `afplay`). En otro sistema, dilo y para.

```sh
sw_vers -productVersion
sh "${CLAUDE_PLUGIN_ROOT}/server/run-node.sh" --version
command -v brew ffmpeg whisper-server python3.12
ls -lh ~/.cache/claudoice/ 2>/dev/null
ls -la "$DATA" 2>/dev/null; grep -E '^(CLAUDOICE_|KOKORO_|F5TTS_|QWEN3TTS_|SAY_|WHISPER_)' "$DATA/.env" 2>/dev/null
grep -c '^ELEVENLABS_API_KEY=.' "$DATA/.env" 2>/dev/null
```

- `run-node.sh --version` muestra el Node que usará Claudoice (hace falta el 22 o superior) o explica que falta.
- No muestres nunca `ELEVENLABS_API_KEY`: la última línea solo dice si tiene valor.
- Fíjate en si tienes herramientas `mcp__plugin_claudoice_claudoice__*`. Si no están, el servidor no arrancó, casi siempre porque falta Node. Se arregla en el paso 2 y se reconecta en el 4.

Resume en una lista corta lo que hay y lo que falta. No reinstales lo que funciona.

## 1. Elegir la voz

Decide qué hay que instalar, así que pregúntalo primero:

| `CLAUDOICE_TTS` | Qué es | Qué añade |
|---|---|---|
| `elevenlabs` | La más natural. De pago, con cuota gratuita | Una `ELEVENLABS_API_KEY` de su cuenta de elevenlabs.io |
| `kokoro` | Local y gratis, buena calidad en español | Python 3.12, `espeak-ng` y ~1,4 GB (torch y el modelo) |
| `f5tts` | Local, clona una voz a partir de un audio | Python 3.12, un audio de referencia y ~2,5 GB |
| `qwen3tts` | Local, clona una voz y suena más natural que F5. Solo Apple Silicon (`uname -m` = `arm64`) | Python 3.12, un audio de referencia y ~2,5 GB |
| `macos-say` | La voz del sistema | Nada |

Recomienda `elevenlabs` si ya tiene clave, y si no, `kokoro`.

## 2. Instalar lo que falta

Pide permiso **una vez**, con la lista de lo que vas a instalar y lo que ocupa. Después hazlo todo sin volver a preguntar.

**Homebrew.** Si falta, es lo único que el usuario tiene que hacer fuera de Claude Code, porque pide su contraseña de administrador y tú no puedes escribirla. Pídele que abra la app Terminal, pegue esto y te avise al terminar:

```sh
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

**Paquetes.** Siempre `ffmpeg whisper-cpp` (whisper-cpp trae `whisper-server`). Añade `node` si `run-node.sh` dijo que falta o que es antiguo, `python@3.12` para `kokoro`, `f5tts` y `qwen3tts` si no hay `python3.12`, y `espeak-ng` para `kokoro`:

```sh
brew install ffmpeg whisper-cpp   # + node, python@3.12, espeak-ng según lo que falte
```

**Modelo de Whisper.** Ocupa 1,6 GB (large-v3-turbo), más el VAD de Silero (~1 MB), en `~/.cache/claudoice`. Tarda unos minutos: lánzalo en segundo plano y sigue con lo demás.

```sh
sh "${CLAUDE_PLUGIN_ROOT}/server/scripts/download-model.sh"
```

En un Mac con poca memoria o disco, ofrece uno menor: `sh ".../download-model.sh" small` y, en `.env`, `WHISPER_MODEL=$HOME/.cache/claudoice/ggml-small.bin`.

**Según la voz:**

- **elevenlabs**: pídele la clave por texto. La escribirás en `.env` en el paso 3 sin repetirla en la respuesta. Opcional: `ELEVENLABS_VOICE_ID`.
- **kokoro**: usa `python3.12`, no `python3`. kokoro exige Python 3.10–3.12; el `python3` de macOS es 3.9 y el de Homebrew, más nuevo. Después descarga el modelo y la voz: el servidor de voz espera como mucho 2 minutos a que Kokoro arranque, y la primera descarga podría tardar más.
  ```sh
  python3.12 -m venv "$DATA/.venv" && "$DATA/.venv/bin/pip" install kokoro soundfile
  "$DATA/.venv/bin/python" "${CLAUDE_PLUGIN_ROOT}/server/scripts/kokoro-server.py" --download-only --voice em_santa
  ```
  Voces en español: `ef_dora`, `em_alex`, `em_santa` (`KOKORO_VOICE`). Con una voz de otro idioma, pasa también su primera letra en `--lang`.
- **f5tts**: el venv igual, con `f5-tts soundfile`. El usuario aporta un audio de 5–12 s de **una sola voz** (Claudoice le quita el ruido de fondo antes de usarlo; `CLAUDOICE_CLEAN_REF_AUDIO=false` lo usa tal cual) y su transcripción exacta: guárdalos como `$DATA/voices/ref_5s.wav` y `$DATA/voices/ref_5s.txt` (o pon otras rutas en `F5TTS_REF_AUDIO` y `F5TTS_REF_TEXT`). Clonar la voz de otra persona requiere su permiso: si el audio no es del usuario, pregúntaselo. Después descarga el modelo (~1,4 GB):
  ```sh
  python3.12 -m venv "$DATA/.venv" && "$DATA/.venv/bin/pip" install f5-tts soundfile
  "$DATA/.venv/bin/python" "${CLAUDE_PLUGIN_ROOT}/server/scripts/f5tts-server.py" --download-only
  ```
- **qwen3tts**: la referencia, igual que con f5tts (los mismos archivos de `$DATA/voices/`, o `QWEN3TTS_REF_AUDIO` y `QWEN3TTS_REF_TEXT`), con el mismo permiso si la voz no es del usuario. Claudoice no trae ninguna: cada quien usa la suya. El venv con `mlx-audio soundfile`; si `.venv` ya tiene kokoro o f5-tts, crea otro (`$DATA/.venv-qwen3`) y apunta `QWEN3TTS_PYTHON` a su `bin/python`. Después descarga el modelo (~2 GB):
  ```sh
  python3.12 -m venv "$DATA/.venv" && "$DATA/.venv/bin/pip" install mlx-audio soundfile
  "$DATA/.venv/bin/python" "${CLAUDE_PLUGIN_ROOT}/server/scripts/qwen3tts-server.py" --download-only
  ```

## 3. Escribir `$DATA/.env`

Si no existe, cópialo de la plantilla. Si existe, cambia solo las líneas necesarias:

```sh
mkdir -p "$DATA" && [ -f "$DATA/.env" ] || cp "${CLAUDE_PLUGIN_ROOT}/server/env.example" "$DATA/.env"
```

Como mínimo, `CLAUDOICE_TTS` y lo que pida ese proveedor. Si el venv está en otro sitio, apunta `KOKORO_PYTHON`, `F5TTS_PYTHON` o `QWEN3TTS_PYTHON` a su `bin/python`.

## 4. Aplicar y probar

1. Si en el paso 0 tenías las herramientas de Claudoice, no hay nada que reiniciar: la próxima conversación lee el `.env` nuevo. Si no las tenías, pídele que reconecte `plugin:claudoice:claudoice` en `/mcp`.
2. La primera vez, macOS pide permiso de micrófono para la app de terminal (Terminal, iTerm, VS Code…): basta con aceptarlo. Si `listen` nunca oye nada: Ajustes del Sistema → Privacidad y seguridad → Micrófono.
3. Para que no pida permiso en cada turno de la conversación, ofrece añadir a `permissions.allow` de `~/.claude/settings.json`, sin tocar lo que ya haya, y pidiendo permiso antes de editarlo:
   `mcp__plugin_claudoice_claudoice__start_voice`, `mcp__plugin_claudoice_claudoice__end_voice`,
   `mcp__plugin_claudoice_claudoice__listen`, `mcp__plugin_claudoice_claudoice__speak`, `mcp__plugin_claudoice_claudoice__ask`,
   `mcp__plugin_claudoice_claudoice__set_microphone`.
4. Termina diciéndole que escriba `/claudoice:converse`. No lo lances tú.
