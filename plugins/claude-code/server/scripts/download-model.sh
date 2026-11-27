#!/bin/sh
# Descarga a ~/.cache/claudoice un modelo ggml de Whisper y el modelo Silero VAD (reanuda descargas parciales).
# Uso: sh scripts/download-model.sh [nombre]   (por defecto: large-v3-turbo)
set -eu

MODEL="${1:-large-v3-turbo}"
DIR="${HOME}/.cache/claudoice"
VAD_FILE="ggml-silero-v6.2.0.bin"

# Uso: download <archivo> <url>
download() {
  if [ -f "$DIR/$1" ]; then
    echo "Ya existe: $DIR/$1"
    return
  fi
  echo "Descargando $1 en $DIR ..."
  curl -L --fail -C - -o "$DIR/$1.part" "$2"
  mv "$DIR/$1.part" "$DIR/$1"
  echo "Listo: $DIR/$1"
}

mkdir -p "$DIR"
download "ggml-${MODEL}.bin" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${MODEL}.bin?download=true"
# Sin VAD, Whisper inventa frases cuando el audio no tiene voz.
download "$VAD_FILE" "https://huggingface.co/ggml-org/whisper-vad/resolve/main/${VAD_FILE}?download=true"
[ "$MODEL" = "large-v3-turbo" ] || echo "Recuerda: WHISPER_MODEL=$DIR/ggml-${MODEL}.bin en tu .env"
