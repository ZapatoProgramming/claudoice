"""Servidor HTTP común a los TTS locales de Claudoice (kokoro-server, f5tts-server).

Protocolo que espera src/adapters/shared/local-tts.ts:
  GET  /health      200 cuando ya acepta peticiones (mientras carga, el puerto aún no escucha)
  POST /synthesize  {"text": "..."} -> audio/wav PCM16, o {"error": "..."}

Claudoice descarta el stdout de estos procesos; los errores van a stderr.
"""

import io
import json
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

MAX_BODY_BYTES = 64_000


def wav_bytes(audio, sample_rate):
    """Codifica muestras float (numpy) como WAV PCM16."""
    import soundfile as sf

    buffer = io.BytesIO()
    sf.write(buffer, audio, sample_rate, format='WAV', subtype='PCM_16')
    return buffer.getvalue()


def serve(name, host, port, synthesize):
    """Atiende peticiones hasta que el proceso termine. `synthesize(text)` devuelve el WAV en bytes."""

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
                print(f'{name}: {error}', file=sys.stderr)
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
    server = HTTPServer((host, port), Handler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
