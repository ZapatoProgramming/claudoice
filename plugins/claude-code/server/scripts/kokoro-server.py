#!/usr/bin/env python3
"""Servidor local de Kokoro para Claudoice.

Carga el modelo y la voz una sola vez y responde con el protocolo de local_tts_server.py:
  GET  /health      200 cuando ya acepta peticiones (mientras carga, el puerto aún no escucha)
  POST /synthesize  {"text": "..."} -> audio/wav PCM16 mono 24 kHz, o {"error": "..."}

Para descargar el modelo y la voz sin arrancar el servidor:
  .venv/bin/python scripts/kokoro-server.py --download-only --voice em_santa
"""

import argparse

from local_tts_server import serve, wav_bytes

SAMPLE_RATE = 24_000
REPO_ID = 'hexgrad/Kokoro-82M'


def parse_args():
    parser = argparse.ArgumentParser(description='Servidor local de Kokoro para Claudoice.')
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int)
    parser.add_argument('--lang', default='e', help="Idioma de Kokoro: 'e' español, 'a' inglés americano…")
    parser.add_argument('--voice', default='em_santa')
    parser.add_argument('--speed', type=float, default=1.0)
    parser.add_argument('--download-only', action='store_true', help='Descarga y carga el modelo y la voz, y termina.')
    args = parser.parse_args()
    if not args.download_only and args.port is None:
        parser.error('--port es obligatorio salvo con --download-only')
    return args


def main():
    args = parse_args()

    # Importar torch y cargar el modelo tarda unos segundos: se hace antes de abrir el puerto.
    import numpy as np
    from kokoro import KPipeline

    pipeline = KPipeline(lang_code=args.lang, repo_id=REPO_ID)

    def synthesize(text):
        chunks = []
        for _graphemes, _phonemes, audio in pipeline(text, voice=args.voice, speed=args.speed):
            if audio is not None:
                chunks.append(audio.detach().cpu().numpy() if hasattr(audio, 'detach') else np.asarray(audio))
        if not chunks:
            raise ValueError('Kokoro no generó audio para ese texto.')
        return wav_bytes(np.concatenate(chunks), SAMPLE_RATE)

    # Descarga (si falta) y carga la voz ahora, para que la primera frase no espere.
    synthesize('Hola.')
    if args.download_only:
        print('Kokoro descargado y listo.')
        return
    serve('kokoro-server', args.host, args.port, synthesize)


if __name__ == '__main__':
    main()
