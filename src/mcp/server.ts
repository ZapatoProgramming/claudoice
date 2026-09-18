import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createAsk, type Ask } from '../core/ask.js';
import { VoiceError, messageOf } from '../core/errors.js';
import type { Listen } from '../core/listen.js';
import { createMemoryLockHub } from '../core/memory-lock.js';
import type { SessionLock, VoiceResource } from '../core/ports.js';
import type { Speak } from '../core/speak.js';
import { createVoiceSession } from '../core/voice-session.js';
import { askInputShape, listenInputShape, speakInputShape, startVoiceInputShape } from './schemas.js';

export const SERVER_NAME = 'claudoice';
export const SERVER_VERSION = '0.1.0';

export const SERVER_INSTRUCTIONS = [
  'Claudoice da voz a Claude: `listen` escucha al usuario por el micrófono, `speak` le responde en voz alta y `ask` le hace una pregunta con opciones.',
  'Responde siempre de forma breve y directa (1–3 frases): sin introducciones, sin resúmenes finales y sin detalles que no se hayan pedido. Si el usuario pide más detalle, amplía solo esa respuesta.',
  'Pasa a `speak` solo texto plano pensado para oírse: sin markdown, código, rutas, URLs ni listas. Si hay código, muéstralo en el texto de la respuesta y en voz di únicamente qué hace.',
  'Durante una conversación por voz, cuando necesites que el usuario elija entre opciones usa `ask` (una pregunta por llamada), nunca un selector de la terminal.',
  'Solo un chat puede usar la voz a la vez. Si una herramienta de voz devuelve {"status":"paused"}, otro chat la tomó: no uses más herramientas de voz y avisa por texto.',
  'Para conversar en bucle el usuario usa el comando /claudoice:converse.',
].join('\n');

export interface VoiceServerOptions {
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
  readonly name?: string;
  readonly version?: string;
  readonly instructions?: string;
}

/** Adaptador de entrada MCP: traduce llamadas a tools en casos de uso y errores en resultados legibles. */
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
  });

  const server = new McpServer(
    { name: options.name ?? SERVER_NAME, version: options.version ?? SERVER_VERSION },
    { instructions: options.instructions ?? SERVER_INSTRUCTIONS },
  );

  server.registerTool(
    'start_voice',
    {
      title: 'Reservar la voz',
      description:
        'Llámalo al empezar una conversación por voz. Devuelve JSON: {"status":"started"} si la voz es de este chat, ' +
        'o {"status":"busy","owner":{"label":"…","activeForMinutes":4}} si otro chat la está usando. ' +
        'En ese caso pregunta al usuario por texto si quiere pausarla allí y, si acepta, vuelve a llamar con takeover: true.',
      inputSchema: startVoiceInputShape,
    },
    async ({ takeover }) => toToolResult(async () => JSON.stringify(await session.start({ takeover }))),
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
    'listen',
    {
      title: 'Escuchar al usuario',
      description:
        'Abre el micrófono, espera a que el usuario hable y termine (pausa de ~2 s) y devuelve JSON: ' +
        '{"status":"ok","text":"…"} con lo que dijo, {"status":"no_speech"} si nadie habló, ' +
        '{"status":"exit","text":"…"} si pidió terminar, o {"status":"paused"} si otro chat tomó la voz.',
      inputSchema: listenInputShape,
    },
    async ({ maxSeconds }, extra) =>
      toToolResult(async () => JSON.stringify(await session.listen({ maxSeconds, signal: extra.signal }))),
  );

  server.registerTool(
    'speak',
    {
      title: 'Hablar al usuario',
      description:
        'Dice el texto en voz alta y espera a que termine de sonar. Úsalo con la versión hablada y breve ' +
        'de tu respuesta: 1–3 frases en texto plano. Al terminar deja el micrófono escuchando (salvo listenAfter: false): ' +
        'lo que el usuario diga desde entonces lo recoge la siguiente llamada a listen. ' +
        'Devuelve {"status":"ok"} o {"status":"paused"} si otro chat tomó la voz.',
      inputSchema: speakInputShape,
    },
    async ({ text, listenAfter }, extra) =>
      toToolResult(async () => JSON.stringify(await session.speak({ text, listenAfter, signal: extra.signal }))),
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
        '{"status":"exit","text":"…"} si pidió terminar; o {"status":"paused"} si otro chat tomó la voz. ' +
        'Úsalo en lugar de un selector de la terminal durante la conversación por voz.',
      inputSchema: askInputShape,
    },
    async ({ question, options: choices, recommended, maxSeconds }, extra) =>
      toToolResult(async () =>
        JSON.stringify(
          await session.ask({ question, options: choices, recommended, maxSeconds, signal: extra.signal }),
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
