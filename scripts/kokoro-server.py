#!/usr/bin/env python3
"""Servidor local de Kokoro para Claudoice.

Carga el modelo y la voz una sola vez y responde por HTTP:
  GET  /health      200 cuando ya acepta peticiones (mientras carga, el puerto aún no escucha)
  POST /synthesize  {"text": "..."} -> audio/wav PCM16 mono 24 kHz, o {"error": "..."}

Claudoice descarta su stdout; los errores van a stderr.
"""

import argparse
import io
import json
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

SAMPLE_RATE = 24_000
REPO_ID = 'hexgrad/Kokoro-82M'
MAX_BODY_BYTES = 64_000


def parse_args():
    parser = argparse.ArgumentParser(description='Servidor local de Kokoro para Claudoice.')
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--lang', default='e', help="Idioma de Kokoro: 'e' español, 'a' inglés americano…")
    parser.add_argument('--voice', default='em_santa')
    parser.add_argument('--speed', type=float, default=1.0)
    return parser.parse_args()


def main():
    args = parse_args()

    # Importar torch y cargar el modelo tarda unos segundos: se hace antes de abrir el puerto.
    import numpy as np
    import soundfile as sf
    from kokoro import KPipeline

    pipeline = KPipeline(lang_code=args.lang, repo_id=REPO_ID)

    def synthesize(text):
        chunks = []
        for _graphemes, _phonemes, audio in pipeline(text, voice=args.voice, speed=args.speed):
            if audio is not None:
                chunks.append(audio.detach().cpu().numpy() if hasattr(audio, 'detach') else np.asarray(audio))
        if not chunks:
            raise ValueError('Kokoro no generó audio para ese texto.')
        buffer = io.BytesIO()
        sf.write(buffer, np.concatenate(chunks), SAMPLE_RATE, format='WAV', subtype='PCM_16')
        return buffer.getvalue()

    # Descarga (si falta) y carga la voz ahora, para que la primera frase no espere.
    synthesize('Hola.')

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == '/health':
                self._send(200, 'text/plain', b'ok')
            else:
                self._send_error(404, 'Ruta desconocida.')

        def do_POST(self):
            if self.path != '/synthesize':
                return self._send_error(404, 'Ruta desconocida.')
            try:
                length = int(self.headers.get('Content-Length') or 0)
                if length > MAX_BODY_BYTES:
                    return self._send_error(413, 'Texto demasiado largo.')
                body = json.loads(self.rfile.read(length) or b'{}')
            except ValueError:
                return self._send_error(400, 'El cuerpo debe ser JSON con "text".')
            text = body.get('text') if isinstance(body, dict) else None
            if not isinstance(text, str) or not text.strip():
                return self._send_error(400, 'Falta "text".')
            try:
                wav = synthesize(text.strip())
            except Exception as error:
                print(f'kokoro-server: {error}', file=sys.stderr)
                return self._send_error(500, str(error))
            self._send(200, 'audio/wav', wav)

        def _send(self, status, content_type, payload):
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def _send_error(self, status, message):
            self._send(status, 'application/json', json.dumps({'error': message}).encode('utf-8'))

        def log_message(self, format, *args):
            # Sin log por petición: stderr queda para los errores que Claudoice muestra al fallar.
            pass

    # Un solo hilo: el modelo atiende las frases de una en una.
    server = HTTPServer((args.host, args.port), Handler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
