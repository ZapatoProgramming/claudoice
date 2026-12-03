import { z } from 'zod';
import { MAX_CHOICE_OPTIONS, MIN_CHOICE_OPTIONS } from '../core/choice-prompt.js';
import { DEFAULT_LISTEN_SECONDS } from '../core/listen.js';

/** Por debajo de los 2 min en que Claude Code pasa una tool a segundo plano, dejando margen para transcribir. */
export const MAX_LISTEN_SECONDS = 100;
/** Refuerza la concisión y acota el coste de TTS. */
export const MAX_SPEAK_CHARS = 800;

export const listenInputShape = {
  maxSeconds: z
    .number()
    .int()
    .min(5)
    .max(MAX_LISTEN_SECONDS)
    .optional()
    .describe(`Segundos máximos de escucha (por defecto ${DEFAULT_LISTEN_SECONDS}). Si nadie habla, devuelve no_speech.`),
};

/** Solo se publica si el host sabe avisar de lo que escribe el usuario; lo rellena su hook, nunca el modelo. */
export const transcriptPathInputShape = {
  transcriptPath: z
    .string()
    .min(1)
    .optional()
    .describe('Lo añade el host automáticamente. No lo pases.'),
};

export const speakInputShape = {
  text: z
    .string()
    .min(1)
    .max(MAX_SPEAK_CHARS)
    .describe(
      'Texto plano y breve (1–3 frases) para decir en voz alta. Sin markdown, código, rutas ni URLs. ' +
        'Lo que va en una línea suena seguido; separa con un salto de línea solo ideas que no tengan relación.',
    ),
  listenAfter: z
    .boolean()
    .optional()
    .describe(
      'Por defecto true: al terminar abre el micrófono y suena la señal, así que llama a listen justo después. ' +
        'false si no esperas respuesta (despedida, aviso de que sigues trabajando).',
    ),
};

export const setMicrophoneInputShape = {
  name: z
    .string()
    .min(1)
    .max(200)
    .describe('Nombre exacto del micrófono, tal como aparece en `available`.'),
};

/** Solo se publica para hosts que alternan voz y texto (la conversación nativa de OpenCode). */
export const speakWaitInputShape = {
  wait: z
    .boolean()
    .optional()
    .describe('true para que speak no devuelva hasta que termine de sonar; cancelarlo calla la voz.'),
};

/** Solo se publica si el host tiene canal de pasos; lo rellena su hook, nunca el modelo. */
export const sessionIdInputShape = {
  sessionId: z.string().min(1).optional().describe('Lo añade el host automáticamente. No lo pases.'),
};

export const startVoiceInputShape = {
  takeover: z
    .boolean()
    .optional()
    .describe('true para pausar la conversación por voz de otro chat y usarla aquí. Solo después de confirmarlo con el usuario.'),
  input: z
    .enum(['voice', 'text'])
    .optional()
    .describe(
      'text si el usuario va a escribir en lugar de hablar: no se pregunta por el micrófono ni se abre, y speak sigue ' +
        'disponible. voice vuelve a escucharle. Sin él, el modo no cambia.',
    ),
};

export const askInputShape = {
  question: z.string().min(1).max(200).describe('Pregunta breve, en una sola frase.'),
  options: z
    .array(
      z.object({
        label: z.string().min(1).max(60).describe('Nombre corto de la opción, fácil de decir en voz alta.'),
        description: z.string().max(120).optional().describe('Aclaración breve (opcional).'),
      }),
    )
    .min(MIN_CHOICE_OPTIONS)
    .max(MAX_CHOICE_OPTIONS)
    .describe(`Entre ${MIN_CHOICE_OPTIONS} y ${MAX_CHOICE_OPTIONS} opciones. El usuario puede elegir por número o por nombre.`),
  recommended: z
    .number()
    .int()
    .min(1)
    .max(MAX_CHOICE_OPTIONS)
    .optional()
    .describe('Número de la opción recomendada, empezando en 1.'),
  maxSeconds: listenInputShape.maxSeconds,
};
