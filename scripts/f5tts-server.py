#!/usr/bin/env python3
"""Servidor local de F5-TTS para Claudoice: habla con la voz de un audio de referencia.

Carga el modelo una sola vez y responde con el protocolo de local_tts_server.py:
  GET  /health      200 cuando ya acepta peticiones (mientras carga, el puerto aún no escucha)
  POST /synthesize  {"text": "..."} -> audio/wav PCM16 mono 24 kHz, o {"error": "..."}

Para descargar el modelo sin arrancar el servidor:
  .venv/bin/python scripts/f5tts-server.py --download-only
"""

import argparse
import sys

from local_tts_server import serve, wav_bytes

DEFAULT_CHECKPOINT = 'hf://jpgallegoar/F5-Spanish/model_1250000.safetensors'
DEFAULT_VOCAB = 'hf://jpgallegoar/F5-Spanish/vocab.txt'


def parse_args():
    parser = argparse.ArgumentParser(description='Servidor local de F5-TTS para Claudoice.')
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int)
    parser.add_argument('--ref-audio', help='Audio de la voz a clonar (5–12 s).')
    parser.add_argument('--ref-text', help='Archivo de texto con la transcripción exacta del audio de referencia.')
    parser.add_argument('--model', default='F5TTS_Base', help='Arquitectura del checkpoint (config de f5_tts).')
    parser.add_argument('--checkpoint', default=DEFAULT_CHECKPOINT, help='Ruta local o hf://usuario/repo/archivo.')
    parser.add_argument('--vocab', default=DEFAULT_VOCAB)
    parser.add_argument('--speed', type=float, default=1.0)
    parser.add_argument('--nfe-step', type=int, default=32)
    parser.add_argument('--seed', type=int, default=1234)
    parser.add_argument('--download-only', action='store_true', help='Descarga y carga el modelo, y termina.')
    args = parser.parse_args()
    if not args.download_only and (args.port is None or not args.ref_audio or not args.ref_text):
        parser.error('--port, --ref-audio y --ref-text son obligatorios salvo con --download-only')
    return args


def read_ref_text(path):
    with open(path, encoding='utf-8') as file:
        text = file.read().strip()
    # Sin transcripción, F5-TTS descargaría Whisper para transcribir la referencia en cada arranque.
    if not text:
        sys.exit(f'f5tts-server: la transcripción de referencia está vacía: {path}')
    return text


def main():
    args = parse_args()
    ref_text = None if args.download_only else read_ref_text(args.ref_text)

    # Importar torch y cargar el modelo tarda: se hace antes de abrir el puerto.
    from cached_path import cached_path
    from f5_tts.api import F5TTS

    tts = F5TTS(
        model=args.model,
        ckpt_file=str(cached_path(args.checkpoint)),
        vocab_file=str(cached_path(args.vocab)),
    )
    if args.download_only:
        print('F5-TTS descargado y listo.')
        return

    def quiet(*_args, **_kwargs):
        pass

    def synthesize(text):
        wav, sample_rate, _spectrogram = tts.infer(
            ref_file=args.ref_audio,
            ref_text=ref_text,
            gen_text=text,
            show_info=quiet,
            progress=None,
            speed=args.speed,
            nfe_step=args.nfe_step,
            # Semilla fija: el timbre no cambia de una frase a otra.
            seed=args.seed,
        )
        return wav_bytes(wav, sample_rate)

    # Prepara la referencia (la convierte y la cachea) ahora, para que la primera frase no espere.
    synthesize('Hola.')
    serve('f5tts-server', args.host, args.port, synthesize)


if __name__ == '__main__':
    main()
