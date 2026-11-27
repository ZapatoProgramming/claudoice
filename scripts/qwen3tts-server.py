#!/usr/bin/env python3
"""Servidor local de Qwen3-TTS (MLX, Apple Silicon) para Claudoice: habla con la voz de un audio de referencia.

Carga el modelo una sola vez y responde con el protocolo de local_tts_server.py:
  GET  /health      200 cuando ya acepta peticiones (mientras carga, el puerto aún no escucha)
  POST /synthesize  {"text": "..."} -> audio/wav PCM16 mono 24 kHz, o {"error": "..."}

Clona la voz en modo ICL (audio + transcripción exacta), que copia el timbre y la forma de hablar mejor que solo
el audio. La referencia debe ser tuya o de alguien que te haya dado permiso: Claudoice no trae ninguna.

Para descargar el modelo sin arrancar el servidor:
  .venv/bin/python scripts/qwen3tts-server.py --download-only
"""

import argparse
import sys

from local_tts_server import serve, wav_bytes

DEFAULT_MODEL = 'mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit'


def parse_args():
    parser = argparse.ArgumentParser(description='Servidor local de Qwen3-TTS para Claudoice.')
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int)
    parser.add_argument('--ref-audio', help='Audio de la voz a clonar (5–12 s, una sola voz, sin ruido).')
    parser.add_argument('--ref-text', help='Archivo de texto con la transcripción exacta del audio de referencia.')
    parser.add_argument('--model', default=DEFAULT_MODEL, help='Un modelo Base de mlx-community.')
    parser.add_argument('--language', default='spanish', help='"spanish", "english"… o "auto".')
    parser.add_argument('--temperature', type=float, default=0.9)
    parser.add_argument('--download-only', action='store_true', help='Descarga y carga el modelo, y termina.')
    args = parser.parse_args()
    if not args.download_only and (args.port is None or not args.ref_audio or not args.ref_text):
        parser.error('--port, --ref-audio y --ref-text son obligatorios salvo con --download-only')
    return args


def read_ref_text(path):
    with open(path, encoding='utf-8') as file:
        text = file.read().strip()
    # Sin transcripción, Qwen3-TTS solo copia el timbre y pierde la forma de hablar.
    if not text:
        sys.exit(f'qwen3tts-server: la transcripción de referencia está vacía: {path}')
    return text


def main():
    args = parse_args()
    ref_text = None if args.download_only else read_ref_text(args.ref_text)

    # Importar MLX y cargar el modelo tarda: se hace antes de abrir el puerto.
    import numpy as np
    from mlx_audio.tts.utils import load_model

    model = load_model(args.model)
    if args.download_only:
        print('Qwen3-TTS descargado y listo.')
        return

    def synthesize(text):
        segments = [
            np.asarray(result.audio, dtype=np.float32)
            for result in model.generate(
                text=text,
                ref_audio=args.ref_audio,
                ref_text=ref_text,
                lang_code=args.language,
                temperature=args.temperature,
            )
        ]
        if not segments:
            raise RuntimeError('el modelo no generó audio')
        return wav_bytes(np.concatenate(segments), model.sample_rate)

    # Codifica la referencia (la cachea el modelo) ahora, para que la primera frase no espere.
    synthesize('Hola.')
    serve('qwen3tts-server', args.host, args.port, synthesize)


if __name__ == '__main__':
    main()
