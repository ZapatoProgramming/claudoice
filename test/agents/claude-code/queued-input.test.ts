import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isTypedMessage, queuedInput } from '../../../src/agents/claude-code/queued-input.js';

const line = (record: unknown) => `${JSON.stringify(record)}\n`;
const enqueue = (content?: string) =>
  line({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-09-18T18:56:31.238Z', sessionId: 's', content });
const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resuelve `'typed'` si llega un mensaje antes de `ms`, o `'timeout'` si no. */
const within = (promise: Promise<void>, ms = 80) =>
  Promise.race([promise.then(() => 'typed' as const), tick(ms).then(() => 'timeout' as const)]);

let dir: string;
let transcript: string;
const controllers: AbortController[] = [];
const watch = (path = transcript) => {
  const controller = new AbortController();
  controllers.push(controller);
  return queuedInput(path).next(controller.signal);
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'claudoice-queue-'));
  transcript = join(dir, 'session.jsonl');
  await writeFile(transcript, line({ type: 'user', message: 'hola' }));
});

afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort();
  await rm(dir, { recursive: true, force: true });
});

describe('queuedInput', () => {
  it('avisa cuando Claude Code encola un mensaje escrito', async () => {
    const next = watch();
    await tick();
    await appendFile(transcript, enqueue('Mejor revisa el login'));

    await expect(within(next)).resolves.toBe('typed');
  });

  it('ignora los mensajes encolados antes de empezar a escuchar', async () => {
    await appendFile(transcript, enqueue('mensaje ya entregado'));
    const next = watch();

    await expect(within(next)).resolves.toBe('timeout');
  });

  it('ignora el resto de anotaciones de la cola y las notificaciones de tareas', async () => {
    const next = watch();
    await tick();
    await appendFile(
      transcript,
      line({ type: 'queue-operation', operation: 'remove', content: 'x', reason: 'absorbed_mid_turn' }) +
        line({ type: 'queue-operation', operation: 'dequeue' }) +
        enqueue() +
        enqueue('<task-notification>\n<task-id>1</task-id>\n</task-notification>'),
    );

    await expect(within(next)).resolves.toBe('timeout');
  });

  it('reconoce una línea que llega partida en dos escrituras', async () => {
    const next = watch();
    await tick();
    const record = enqueue('¿Qué opción recomiendas?');
    await appendFile(transcript, record.slice(0, 20));
    await tick();
    await appendFile(transcript, record.slice(20));

    await expect(within(next)).resolves.toBe('typed');
  });

  it('si el transcript aún no existe, no toma su contenido inicial como mensaje nuevo', async () => {
    const missing = join(dir, 'nuevo.jsonl');
    const next = watch(missing);
    await tick();
    await writeFile(missing, enqueue('historial'));

    await expect(within(next)).resolves.toBe('timeout');
  });

  it('si el transcript aparece después, avisa de los mensajes que se encolan a continuación', async () => {
    const missing = join(dir, 'nuevo.jsonl');
    const next = watch(missing);
    await tick();
    await writeFile(missing, line({ type: 'user', message: 'hola' }));
    await tick();
    await appendFile(missing, enqueue('Ahora sí'));

    await expect(within(next)).resolves.toBe('typed');
  });

  it('deja de vigilar al abortar sin resolver', async () => {
    const controller = new AbortController();
    const next = queuedInput(transcript).next(controller.signal);
    controller.abort();
    await appendFile(transcript, enqueue('tarde'));

    await expect(within(next)).resolves.toBe('timeout');
  });
});

describe('isTypedMessage', () => {
  it('acepta solo encolados con texto del usuario', () => {
    expect(isTypedMessage(enqueue('hola').trim())).toBe(true);
    expect(isTypedMessage(enqueue('   ').trim())).toBe(false);
    expect(isTypedMessage('{"type":"queue-operation", roto')).toBe(false);
    expect(isTypedMessage(line({ type: 'user', content: 'queue-operation' }).trim())).toBe(false);
  });
});
