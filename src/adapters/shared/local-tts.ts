import { VoiceError } from '../../core/errors.js';
import type { TextToSpeech } from '../../core/ports.js';
import { LOCAL_HOST, launchLocalServer, type LaunchLocalServerDeps, type LocalServer } from './local-server.js';
import { fileExists, scriptPath, setupHint, venvInstallHint } from './paths.js';
import { replyErrorDetail, residentServer } from './resident-server.js';

export interface LocalServerTtsOptions {
  /** Id del puerto, p. ej. "kokoro". */
  readonly id: string;
  /** Nombre del servidor en los mensajes de error, p. ej. "kokoro-server". */
  readonly name: string;
  readonly launch: () => Promise<LocalServer>;
  readonly synthesisTimeoutMs: number;
  readonly fetch?: typeof fetch;
}

/**
 * TTS que delega en un servidor local de Python con el protocolo de scripts/local_tts_server.py:
 * `POST /synthesize {"text"}` → audio/wav, o `{"error"}`. El servidor vive entre frases (ver `residentServer`).
 */
export function localServerTts(options: LocalServerTtsOptions): TextToSpeech {
  const { name } = options;
  const server = residentServer({
    name,
    launch: options.launch,
    requestTimeoutMs: options.synthesisTimeoutMs,
    fetch: options.fetch,
  });

  return {
    id: options.id,
    warmUp: () => server.warmUp(),
    release: () => server.release(),

    async synthesize(text, { signal } = {}) {
      const reply = await server.request('/synthesize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
        signal,
      });
      if (!reply.ok) {
        throw new VoiceError('PROVIDER_FAILED', `${name} no pudo generar el audio: ${replyErrorDetail(reply)}`);
      }
      if (reply.data.byteLength === 0) throw new VoiceError('PROVIDER_FAILED', `${name} devolvió un audio vacío.`);
      return { data: reply.data, mimeType: 'audio/wav' };
    },
  };
}

/** Un servidor de TTS de scripts/ escrito sobre local_tts_server.py (kokoro-server.py, f5tts-server.py…). */
export interface PythonTtsServerSpec {
  /** Nombre del script en scripts/, p. ej. "kokoro-server.py". Sin ".py", es el nombre del servidor en los errores. */
  readonly script: string;
  /** Intérprete de Python con los paquetes del modelo instalados. */
  readonly python: string;
  /** Paquetes de pip que necesita, para decir cómo crear el entorno. */
  readonly packages: string;
  /** Variable con la que se indica otro intérprete, p. ej. KOKORO_PYTHON. */
  readonly pythonEnv: string;
  readonly startupTimeoutMs: number;
  /** Argumentos propios del modelo. El script, el host y el puerto los pone `launchPythonTtsServer`. */
  readonly args: readonly string[];
}

/** Arranca el servidor de Python en un puerto libre y resuelve cuando el modelo está cargado. */
export function launchPythonTtsServer(spec: PythonTtsServerSpec, deps: LaunchLocalServerDeps = {}): Promise<LocalServer> {
  return launchLocalServer(
    {
      name: spec.script.replace(/\.py$/, ''),
      binary: spec.python,
      installHint: `${setupHint('instalarlo', `Crea el entorno con: ${venvInstallHint(spec.packages)}`)}, o indica otro intérprete en ${spec.pythonEnv}.`,
      startupTimeoutMs: spec.startupTimeoutMs,
      args: (port) => [scriptPath(spec.script), '--host', LOCAL_HOST, '--port', String(port), ...spec.args],
      // El Python de macOS puede reescribir argv[0]; el nombre del script sí se conserva en la línea de comando.
      signature: (port) => [spec.script, `--port ${port}`],
    },
    deps,
  );
}

/** La voz que clona un TTS (F5-TTS, Qwen3-TTS): un audio y su transcripción exacta, y las variables que los cambian. */
export interface VoiceReference {
  readonly audio: string;
  readonly audioEnv: string;
  readonly text: string;
  readonly textEnv: string;
}

/**
 * Comprueba que la voz de referencia existe antes de arrancar el servidor: sin ella, cargaría el modelo durante
 * minutos para después fallar.
 */
export async function requireVoiceReference(
  engine: string,
  reference: VoiceReference,
  exists: (path: string) => Promise<boolean> = fileExists,
): Promise<void> {
  const files = [
    { what: 'el audio de referencia', path: reference.audio, env: reference.audioEnv },
    { what: 'la transcripción de referencia', path: reference.text, env: reference.textEnv },
  ];
  for (const { what, path, env } of files) {
    if (await exists(path)) continue;
    throw new VoiceError(
      'CONFIG_INVALID',
      `No encuentro ${what} de ${engine} en ${path}. Usa una voz que sea tuya o que tengas permiso para usar, o indica otra ruta en ${env}.`,
    );
  }
}
