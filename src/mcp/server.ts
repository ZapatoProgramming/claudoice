import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { genericAgent, type AgentProfile } from '../agents/profile.js';
import { createConversationPrompt, createServerInstructions } from '../conversation/prompt.js';
import { createAsk, type Ask } from '../core/ask.js';
import { VoiceError, messageOf } from '../core/errors.js';
import type { Listen } from '../core/listen.js';
import { createMemoryLockHub } from '../core/memory-lock.js';
import type { MicrophoneSelector } from '../core/microphone.js';
import type { SessionLock, TypedInput, VoiceResource } from '../core/ports.js';
import type { Speak } from '../core/speak.js';
import { createVoiceSession, type VoiceSession } from '../core/voice-session.js';
import {
  askInputShape,
  listenInputShape,
  sessionIdInputShape,
  setMicrophoneInputShape,
  speakInputShape,
  speakWaitInputShape,
  startVoiceInputShape,
  transcriptPathInputShape,
} from './schemas.js';

export const SERVER_NAME = 'claudoice';
/** Lo que se anuncia si quien compone el servidor no dice su versión. */
const UNKNOWN_VERSION = '0.0.0';

export const SERVER_INSTRUCTIONS = createServerInstructions();

export interface VoiceMcpServerOptions {
  readonly name?: string;
  /** Versión que se anuncia al cliente MCP. La entrada pasa la del package.json: así no hay que mantenerla aquí. */
  readonly version?: string;
  readonly instructions?: string;
  /** Presentación del host; por defecto, MCP genérico sin hooks ni comandos de Claude Code. */
  readonly agent?: AgentProfile;
  /**
   * Si el host anota lo que el usuario escribe en un transcript (Claude Code), `listen` y `ask` aceptan su ruta
   * y se cortan en cuanto llega un mensaje escrito. Sin esta opción, el argumento no se publica.
   */
  readonly typedInput?: (transcriptPath: string) => TypedInput;
  /**
   * Si el host envía pasos e interrupciones por un canal (Claude Code), `start_voice` acepta el id de su sesión y lo
   * entrega aquí antes de empezar: el canal solo atiende a esa sesión. Sin esta opción, el argumento no se publica.
   */
  readonly onSession?: (sessionId: string) => void;
}

export interface VoiceServerOptions extends VoiceMcpServerOptions {
  readonly listen: Listen;
  readonly speak: Speak;
  /** Por defecto se compone con `listen` y `speak`. */
  readonly ask?: Ask;
  /** Reserva de voz entre chats. Por defecto, una reserva en memoria que nunca está ocupada. */
  readonly lock?: SessionLock;
  readonly lockCheckIntervalMs?: number;
  /** Recursos de los proveedores (p. ej. el modelo de Whisper): se preparan en start_voice y se liberan al soltar la voz. */
  readonly resources?: readonly VoiceResource[];
  /** Tiempo que se mantienen los recursos tras end_voice por si la voz se retoma en este chat. Por defecto, 0. */
  readonly releaseDelayMs?: number;
  /** Tiempo sin operaciones de voz tras el que se liberan los recursos aunque no se llame a end_voice. Por defecto, 0 (nunca). */
  readonly idleReleaseMs?: number;
  /** Qué micrófono escucha. Sin él, nunca se pregunta y `set_microphone` devuelve un error. */
  readonly microphone?: MicrophoneSelector;
}

/** Atajo compatible para consumidores que quieren componer la sesión y el servidor en una llamada. */
export function createVoiceServer(options: VoiceServerOptions): McpServer {
  const session = createVoiceSession({
    lock: options.lock ?? createMemoryLockHub().lockFor(SERVER_NAME),
    listen: options.listen,
    speak: options.speak,
    ask: options.ask ?? createAsk({ listen: options.listen, speak: options.speak }),
    checkIntervalMs: options.lockCheckIntervalMs,
    resources: options.resources,
    releaseDelayMs: options.releaseDelayMs,
    idleReleaseMs: options.idleReleaseMs,
    microphone: options.microphone,
  });
  return createVoiceMcpServer(session, options);
}

/** Adaptador MCP puro: recibe una sesión ya compuesta; su identidad y ciclo de vida los decide el host. */
export function createVoiceMcpServer(session: VoiceSession, options: VoiceMcpServerOptions = {}): McpServer {
  const agent = options.agent ?? genericAgent;
  // El argumento es opcional: tiparlo siempre presente solo permite leerlo; sin la opción nunca llega.
  const typedInputShape = (options.typedInput ? transcriptPathInputShape : {}) as typeof transcriptPathInputShape;
  const sessionShape = (options.onSession ? sessionIdInputShape : {}) as typeof sessionIdInputShape;
  const typedInputFor = (transcriptPath: string | undefined) =>
    transcriptPath && options.typedInput ? options.typedInput(transcriptPath) : undefined;
  const server = new McpServer(
    { name: options.name ?? SERVER_NAME, version: options.version ?? UNKNOWN_VERSION },
    { instructions: options.instructions ?? createServerInstructions(agent) },
  );

  server.registerPrompt(
    'converse',
    {
      title: 'Conversar por voz',
      description: 'Conversación por voz: escucha, responde y vuelve a escuchar hasta que el usuario pida salir.',
      argsSchema: {
        instructions: z.string().optional().describe('Instrucciones adicionales del usuario para esta conversación.'),
      },
    },
    ({ instructions }) => ({
      messages: [{ role: 'user', content: { type: 'text', text: createConversationPrompt(agent, instructions) } }],
    }),
  );

  const hostInputControl = agent.hostInputControl ?? true;
  const speakWaitShape = (hostInputControl ? speakWaitInputShape : {}) as typeof speakWaitInputShape;
  if (hostInputControl) {
    server.registerTool(
      'set_input_mode',
      {
        title: 'Alternar entrada por voz o texto',
        description:
          'Control del host: text cancela la captura, descarta el audio pendiente y cierra el micrófono, ' +
          'pero speak sigue disponible. listen y ask devuelven input_paused mientras se escribe. ' +
          'voice permite escuchar de nuevo. No detecta pulsaciones por sí solo ni libera la reserva de voz.',
        inputSchema: { mode: z.enum(['voice', 'text']) },
      },
      ({ mode }) => toToolResult(async () => {
        await session.setInputMode(mode);
        return JSON.stringify({ status: 'ok', mode });
      }),
    );
  }

  server.registerTool(
    'start_voice',
    {
      title: 'Reservar la voz',
      description:
        'Llámalo al empezar una conversación por voz. Devuelve JSON: {"status":"started"} si la voz es de este chat, ' +
        'o {"status":"busy","owner":{"label":"…","activeForMinutes":4}} si otro chat la está usando. ' +
        'En ese caso pregunta al usuario por texto si quiere pausarla allí y, si acepta, vuelve a llamar con takeover: true. ' +
        'Si "started" trae "chooseMicrophone":{"available":[…],"last":"…"}, hay varios micrófonos: ' +
        'pregunta por texto cuál usar y llama a set_microphone antes de escuchar. ' +
        'Pasa input: "voice" si el usuario va a hablar o input: "text" si va a escribir: con "text" no hay ' +
        'chooseMicrophone, no uses listen ni ask y responde con speak.',
      inputSchema: { ...startVoiceInputShape, ...sessionShape },
    },
    async ({ takeover, input, sessionId }) =>
      toToolResult(async () => {
        if (sessionId) options.onSession?.(sessionId);
        return JSON.stringify(await session.start({ takeover, ...(input ? { input } : {}) }));
      }),
  );

  server.registerTool(
    'end_voice',
    {
      title: 'Liberar la voz',
      description: 'Llámalo al terminar la conversación por voz para que otro chat pueda usarla sin preguntar.',
    },
    async () =>
      toToolResult(async () => {
        await session.end();
        return JSON.stringify({ status: 'ended' });
      }),
  );

  server.registerTool(
    'set_microphone',
    {
      title: 'Elegir el micrófono',
      description:
        'Escucha a partir de ahora por el micrófono con ese nombre (uno de "available" en chooseMicrophone o ' +
        'choose_microphone). Pregúntale antes al usuario cuál quiere. Devuelve {"status":"ok","microphone":"…"} o ' +
        '{"status":"not_found","available":[…]} si ya no está conectado: vuelve a preguntar con esa lista.',
      inputSchema: setMicrophoneInputShape,
    },
    async ({ name }) => toToolResult(async () => JSON.stringify(await session.selectMicrophone(name))),
  );

  server.registerTool(
    'listen',
    {
      title: 'Escuchar al usuario',
      description:
        'Abre el micrófono, espera a que el usuario hable y termine (pausa de ~2 s) y devuelve JSON: ' +
        '{"status":"ok","text":"…"} con lo que dijo, {"status":"no_speech"} si nadie habló, ' +
        '{"status":"exit","text":"…"} si pidió terminar, ' +
        (hostInputControl
          ? '{"status":"input_paused"} si el host detectó texto o en modo escritura, '
          : '{"status":"input_paused"} en modo escritura (start_voice con input: "text"): no vuelvas a escuchar, ') +
        '{"status":"typed"} si el usuario envió un mensaje escrito (te llega aparte: atiéndelo como si lo hubiera dicho), ' +
        '{"status":"choose_microphone","available":[…],"lost":"…"} si no hay micrófono elegido o el elegido se desconectó ' +
        '(pregunta por texto cuál usar y llama a set_microphone), o {"status":"paused"} si otro chat tomó la voz.',
      inputSchema: { ...listenInputShape, ...typedInputShape },
    },
    async ({ maxSeconds, transcriptPath }, extra) =>
      toToolResult(async () =>
        JSON.stringify(
          await session.listen({ maxSeconds, signal: extra.signal, typedInput: typedInputFor(transcriptPath) }),
        ),
      ),
  );

  server.registerTool(
    'speak',
    {
      title: 'Hablar al usuario',
      description:
        'Encola el texto para decirlo en voz alta y devuelve al momento: sigue trabajando mientras suena. ' +
        'Úsalo con la versión hablada y breve de tu respuesta: 1–3 frases en texto plano. Con listenAfter ' +
        '(por defecto), cuando termina de sonar deja el micrófono escuchando (salvo en modo escritura): lo que el ' +
        'usuario diga desde entonces lo recoge la siguiente llamada a listen, que espera a que termine de sonar lo ' +
        'encolado. Devuelve {"status":"ok"} o {"status":"paused"} si otro chat tomó la voz.',
      // La conversación nativa de OpenCode no escucha hasta que calla y, al detenerse, corta la voz.
      inputSchema: { ...speakInputShape, ...speakWaitShape },
    },
    async ({ text, listenAfter, wait }, extra) =>
      toToolResult(async () =>
        JSON.stringify(await session.speak({ text, listenAfter, ...(wait ? { wait } : {}), signal: extra.signal })),
      ),
  );

  server.registerTool(
    'ask',
    {
      title: 'Preguntar con opciones',
      description:
        'Lee en voz alta una pregunta con 2–4 opciones numeradas, escucha la respuesta y la empareja ' +
        '(por número, "la primera", o por nombre). Si el usuario dice "repite", la vuelve a leer. Devuelve JSON: ' +
        '{"status":"selected","option":2,"label":"…","text":"…"}; {"status":"unclear","text":"…"} si no encaja ' +
        'con una única opción (interpreta el texto o confirma); {"status":"no_answer"}; ' +
        '{"status":"exit","text":"…"} si pidió terminar; {"status":"typed"} si respondió por escrito ' +
        '(el mensaje te llega aparte); {"status":"choose_microphone",…} como en listen; ' +
        '{"status":"input_paused"} en modo escritura, donde no se escucha (pregunta por texto); ' +
        'o {"status":"paused"} si otro chat tomó la voz. ' +
        'Úsalo en lugar de un selector de la terminal durante la conversación por voz.',
      inputSchema: { ...askInputShape, ...typedInputShape },
    },
    async ({ question, options: choices, recommended, maxSeconds, transcriptPath }, extra) =>
      toToolResult(async () =>
        JSON.stringify(
          await session.ask({
            question,
            options: choices,
            recommended,
            maxSeconds,
            signal: extra.signal,
            typedInput: typedInputFor(transcriptPath),
          }),
        ),
      ),
  );

  return server;
}

async function toToolResult(task: () => Promise<string>): Promise<CallToolResult> {
  try {
    return { content: [{ type: 'text', text: await task() }] };
  } catch (error) {
    const text = error instanceof VoiceError ? `[${error.code}] ${error.message}` : `[UNEXPECTED] ${messageOf(error)}`;
    return { isError: true, content: [{ type: 'text', text }] };
  }
}
