#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { afplayCue, afplayPlayer } from './adapters/audio/afplay-player.js';
import {
  DEFAULT_MIC_DEVICE,
  avfoundationAudioDevice,
  describeMicInput,
  ffmpegMic,
  listAvfoundationInputs,
} from './adapters/audio/ffmpeg-mic.js';
import { fileMicrophoneMemory } from './adapters/audio/microphone-memory.js';
import { builtinProviders } from './adapters/builtin.js';
import { channelPathFor, listenChannel, reapChannels, type Channel } from './adapters/channel/socket-channel.js';
import { fileSessionLock } from './adapters/lock/file-lock.js';
import { createRegistry, unavailablePort, type PortsByKind, type ProviderKind } from './adapters/registry.js';
import { fileChildRegistry } from './adapters/shared/child-registry.js';
import { PACKAGE_VERSION, setupHint } from './adapters/shared/paths.js';
import { queuedInput } from './agents/claude-code/queued-input.js';
import { resolveAgentContext } from './agents/context.js';
import { createDotEnv, parseAppConfig } from './config.js';
import { createAsk } from './core/ask.js';
import { VoiceError, messageOf } from './core/errors.js';
import { DEFAULT_IDLE_TIMEOUT_MS, createListen } from './core/listen.js';
import { ASK_MIC_DEVICE, createMicrophoneSelection } from './core/microphone.js';
import { createReloadableSession } from './core/reloadable-session.js';
import { createSpeak } from './core/speak.js';
import { createSpeechQueue } from './core/speech-queue.js';
import { createVoiceSession } from './core/voice-session.js';
import { createVoiceMcpServer } from './mcp/server.js';

/** Composition root: el único módulo que conoce a la vez adaptadores concretos, núcleo y MCP. */
async function main(): Promise<void> {
  const dotEnv = createDotEnv();
  dotEnv.refresh();
  const agent = resolveAgentContext(process.env, process.cwd());
  const registry = createRegistry(builtinProviders);

  const resolve = <K extends ProviderKind>(kind: K, id: string): PortsByKind[K] => {
    try {
      return withSetupHint(() => registry.resolve(kind, id, process.env));
    } catch (error) {
      const voiceError = error as VoiceError;
      log(voiceError.message);
      // El servidor arranca igualmente: el error llegará como resultado de la tool.
      return unavailablePort(kind, id, voiceError);
    }
  };

  // Solo Claude Code tiene hooks que narran los pasos: su socket se anuncia con la reserva de la voz.
  const channelPath = agent.profile.id === 'claude-code' ? channelPathFor(process.pid) : undefined;
  let channel: Channel | undefined;

  // Una sesión por conexión stdio. Un host que comparte MCP entre chats necesita un adaptador por conversación.
  const lock = fileSessionLock({ label: agent.label, channel: channelPath });
  process.on('exit', () => {
    lock.releaseSync();
    channel?.closeSync();
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => process.exit(0));
  process.stdin.once('end', () => process.exit(0));

  // Un chat que murió de golpe pudo dejar whisper-server con el modelo en memoria: se libera ya, sin esperar a la voz.
  fileChildRegistry()
    .reapOrphans()
    .then((count) => {
      if (count > 0) log(`liberados ${count} procesos huérfanos`);
    })
    .catch(() => {});

  // Vive fuera de la sesión: la elección sobrevive a que el .env cambie y la sesión se recomponga.
  const microphone = createMicrophoneSelection({
    list: async () => (await listAvfoundationInputs()).map((input) => input.name),
    memory: fileMicrophoneMemory(),
  });

  /** Compone la voz con la configuración del momento: al arrancar y cada vez que cambia el .env. */
  const buildSession = () => {
    const config = withSetupHint(() => parseAppConfig(process.env));
    const stt = resolve('stt', config.stt);
    const tts = resolve('tts', config.tts);
    const askForMic = config.micDevice === ASK_MIC_DEVICE;
    microphone.configure({ ask: askForMic });
    /** El elegido en esta conversación o, si no hay, el del .env (con `ask`, el del sistema hasta que se elija). */
    const micDevice = () => {
      const chosen = microphone.chosen();
      if (chosen) return avfoundationAudioDevice(chosen);
      return askForMic ? DEFAULT_MIC_DEVICE : config.micDevice;
    };

    const listen = createListen({
      source: ffmpegMic({ device: micDevice }),
      stt,
      cue: config.cueSound ? afplayCue(config.cueSound) : undefined,
      language: config.language,
      endpointer: { silenceMs: config.silenceMs },
      // Se consulta solo al fallar: listar dispositivos lanza otro ffmpeg.
      describeInput: () => describeMicInput(micDevice()),
    });
    const player = afplayPlayer();
    const speak = createSpeak({ tts, player });
    log(`voz: STT ${config.stt}, TTS ${config.tts}`);
    return createVoiceSession({
      lock,
      listen,
      speak,
      ask: createAsk({ listen, speak }),
      // `speak` encola y devuelve al momento: la respuesta suena frase a frase mientras Claude sigue trabajando.
      speechQueue: (hooks) => createSpeechQueue({ tts, player, ...hooks }),
      // Lo costoso de los proveedores (el modelo de Whisper) vive mientras este chat tiene la voz
      // y un margen después por si se retoma; otro chat que tome la voz lo libera al momento.
      resources: [tts],
      // Whisper solo hace falta para escuchar: si el usuario escribe, no se carga.
      inputResources: [stt],
      releaseDelayMs: config.keepWarmMs,
      // Si la conversación se abandona sin end_voice (Esc), el modelo se descarga igualmente. Nunca antes de que caduque
      // el micrófono: con CLAUDOICE_KEEP_WARM_MINUTES=0 se recargaría entre una frase y la siguiente.
      idleReleaseMs: Math.max(config.keepWarmMs, DEFAULT_IDLE_TIMEOUT_MS),
      microphone,
    });
  };

  const session = createReloadableSession({
    build: buildSession,
    changed: () => dotEnv.refresh(),
    onBuildError: (error) => log(messageOf(error)),
  });
  /** La sesión de Claude Code de este servidor: el canal solo atiende sus mensajes, no los de otros chats. */
  let hostSession: string | undefined;
  if (channelPath) {
    // Un servidor que murió de golpe pudo dejar su socket.
    reapChannels().catch(() => {});
    listenChannel(channelPath, (message) => {
      if (!hostSession || message.session !== hostSession) return;
      if (message.type === 'step') session.step(message.text);
      else session.interrupt();
    }).then(
      (opened) => {
        channel = opened;
      },
      (error) => log(`sin narración de pasos: ${messageOf(error)}`),
    );
  }

  const server = createVoiceMcpServer(session, {
    version: PACKAGE_VERSION,
    agent: agent.profile,
    // Solo Claude Code tiene un hook que pasa el transcript; otros hosts avisan de lo escrito por su cuenta.
    typedInput: agent.profile.id === 'claude-code' ? queuedInput : undefined,
    onSession: channelPath
      ? (sessionId) => {
        hostSession = sessionId;
      }
      : undefined,
  });

  await server.connect(new StdioServerTransport());
  log(`listo (agente: ${agent.profile.id})`);
}

/** Un error de configuración dice cómo arreglarlo. En el plugin, eso es /claudoice:setup. */
function withSetupHint<T>(build: () => T): T {
  try {
    return build();
  } catch (error) {
    const voiceError =
      error instanceof VoiceError ? error : new VoiceError('CONFIG_INVALID', messageOf(error), { cause: error });
    const hint = setupHint('configurarlo', '');
    throw hint ? new VoiceError(voiceError.code, `${voiceError.message}\n${hint}.`, { cause: voiceError }) : voiceError;
  }
}

// stdout pertenece al protocolo MCP: todo log va a stderr.
const log = (message: string) => console.error(`[claudoice] ${message}`);

main().catch((error: unknown) => {
  log(messageOf(error));
  process.exit(1);
});
