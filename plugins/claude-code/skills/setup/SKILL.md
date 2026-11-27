---
name: setup
description: Instala y configura Claudoice (conversación por voz) en este Mac — ffmpeg, whisper-cpp, el modelo de Whisper, el proveedor de voz y su .env. Úsalo cuando el usuario pida instalar, configurar, preparar o reparar Claudoice o la voz, cambiar de voz o de proveedor (ElevenLabs, Kokoro, F5-TTS, la voz de macOS), o cuando una herramienta de Claudoice falle con MODEL_MISSING, CONFIG_INVALID, un binario que no encuentra o un servidor de Python que no arranca.
---

# Configurar Claudoice

Dos carpetas:

- **Plugin** — `${CLAUDE_PLUGIN_ROOT}`. Se reemplaza en cada actualización: no guardes nada aquí.
- **Datos** — `${CLAUDE_PLUGIN_DATA}`. Persiste: aquí van `.env`, `.venv/` y `voices/`. Empieza cada comando
  con `DATA="${CLAUDE_PLUGIN_DATA}";`. Si la ruta te llega sin sustituir, usa `DATA="$HOME/.claude/plugins/data/claudoice-claudoice"`.

El servidor de voz lee `$DATA/.env` al arrancar. Las variables del shell tienen prioridad.

## 0. Comprobar antes de instalar

Claudoice solo funciona en macOS (micrófono con `avfoundation`, audio con `afplay`). En otro sistema, dilo y para.

Mira qué hay ya y resúmeselo al usuario en una lista corta. No reinstales lo que funciona:

```sh
sw_vers -productVersion; node --version
command -v ffmpeg whisper-server python3 brew
ls -lh ~/.cache/claudoice/ 2>/dev/null
ls -la "$DATA" 2>/dev/null; grep -E '^(CLAUDOICE_|KOKORO_|F5TTS_|SAY_|WHISPER_)' "$DATA/.env" 2>/dev/null
```

No muestres nunca `ELEVENLABS_API_KEY`: comprueba solo si tiene valor (`grep -c '^ELEVENLABS_API_KEY=.' "$DATA/.env"`).

## 1. Dependencias

Pide permiso antes de instalar software. Con Homebrew: `brew install ffmpeg whisper-cpp` (whisper-cpp trae `whisper-server`). Sin Homebrew, indícale <https://brew.sh> y espera.

## 2. Modelo de Whisper

Avisa del tamaño y pide confirmación: el modelo por defecto (large-v3-turbo) ocupa 1,6 GB, más el VAD de Silero (~1 MB), en `~/.cache/claudoice`.

```sh
sh "${CLAUDE_PLUGIN_ROOT}/server/scripts/download-model.sh"
```

En un Mac con poca memoria o disco, ofrece uno menor: `sh ".../download-model.sh" small` y, en `.env`, `WHISPER_MODEL=$HOME/.cache/claudoice/ggml-small.bin`.

## 3. Elegir la voz

Pregúntale al usuario cuál quiere, con estas opciones:

| `CLAUDOICE_TTS` | Qué es | Qué necesita |
|---|---|---|
| `elevenlabs` | La más natural. De pago, con cuota gratuita | `ELEVENLABS_API_KEY` |
| `kokoro` | Local y gratis, buena calidad en español | venv con `kokoro soundfile`, `brew install espeak-ng` |
| `f5tts` | Local, clona una voz a partir de un audio | venv con `f5-tts soundfile`, un audio de referencia, ~1,4 GB de modelo |
| `macos-say` | La voz del sistema, sin instalar nada | — |

Recomienda `elevenlabs` si ya tiene clave, y si no, `kokoro`.

- **elevenlabs**: pídele la clave por texto y escríbela en `.env` sin repetirla en la respuesta. Opcional: `ELEVENLABS_VOICE_ID`.
- **kokoro**:
  ```sh
  python3 -m venv "$DATA/.venv" && "$DATA/.venv/bin/pip" install kokoro soundfile
  ```
  Si pip no encuentra el paquete para esa versión de Python, crea el venv con `python3.12` (`brew install python@3.12`). Voces en español: `ef_dora`, `em_alex`, `em_santa` (`KOKORO_VOICE`).
- **f5tts**: el venv igual, con `f5-tts soundfile`. El usuario aporta un audio de 5–12 s de **una sola voz sin ruido** y su transcripción exacta: guárdalos como `$DATA/voices/ref_5s.wav` y `$DATA/voices/ref_5s.txt` (o pon otras rutas en `F5TTS_REF_AUDIO` y `F5TTS_REF_TEXT`). Clonar la voz de otra persona requiere su permiso: si el audio no es del usuario, pregúntaselo. Para no esperar a la descarga en la primera frase:
  ```sh
  "$DATA/.venv/bin/python" "${CLAUDE_PLUGIN_ROOT}/server/scripts/f5tts-server.py" --download-only
  ```

## 4. Escribir `$DATA/.env`

Si no existe, cópialo de la plantilla. Si existe, cambia solo las líneas necesarias:

```sh
mkdir -p "$DATA" && [ -f "$DATA/.env" ] || cp "${CLAUDE_PLUGIN_ROOT}/server/env.example" "$DATA/.env"
```

Como mínimo, `CLAUDOICE_TTS` y lo que pida ese proveedor. Si el venv está en otro sitio, apunta `KOKORO_PYTHON` o `F5TTS_PYTHON` a su `bin/python`.

## 5. Aplicar y probar

1. El servidor solo relee `.env` al arrancar: pídele al usuario que reconecte `plugin:claudoice:claudoice` en `/mcp`, o que reinicie Claude Code.
2. La primera vez, macOS pide permiso de micrófono para la app de terminal (Terminal, iTerm, VS Code…). Si `listen` nunca oye nada: Ajustes del Sistema → Privacidad y seguridad → Micrófono.
3. Para que no pida permiso en cada turno de la conversación, ofrece añadir a `permissions.allow` de `~/.claude/settings.json`, sin tocar lo que ya haya, y pidiendo permiso antes de editarlo:
   `mcp__plugin_claudoice_claudoice__start_voice`, `mcp__plugin_claudoice_claudoice__end_voice`,
   `mcp__plugin_claudoice_claudoice__listen`, `mcp__plugin_claudoice_claudoice__speak`, `mcp__plugin_claudoice_claudoice__ask`.
4. Termina diciéndole que escriba `/claudoice:converse`. No lo lances tú.
