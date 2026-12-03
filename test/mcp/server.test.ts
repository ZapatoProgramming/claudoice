import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { claudeCodeAgent, opencodeAgent } from '../../src/agents/profile.js';
import { VoiceError } from '../../src/core/errors.js';
import type { Listen, ListenRequest } from '../../src/core/listen.js';
import { createMemoryLockHub } from '../../src/core/memory-lock.js';
import { createMicrophoneSelection } from '../../src/core/microphone.js';
import type { SessionLock } from '../../src/core/ports.js';
import type { Speak, SpeakRequest } from '../../src/core/speak.js';
import type { VoiceSession } from '../../src/core/voice-session.js';
import { createVoiceMcpServer, createVoiceServer, type VoiceMcpServerOptions } from '../../src/mcp/server.js';

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((close) => close()));
});

async function connect(listen: Listen, speak: Speak, lock?: SessionLock, options: VoiceMcpServerOptions = {}) {
  return connectServer(createVoiceServer({ ...options, listen, speak, lock, lockCheckIntervalMs: 5 }));
}

async function connectServer(server: McpServer) {
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

type ToolResult = Awaited<ReturnType<Client['callTool']>>;

const textOf = (result: ToolResult) => (result.content as { type: string; text: string }[])[0]!.text;
const jsonOf = (result: ToolResult) => JSON.parse(textOf(result)) as unknown;

const okListen: Listen = async () => ({ status: 'ok', text: 'hola' });
const okSpeak: Speak = async () => {};

describe('createVoiceServer', () => {
  it('expone las herramientas de voz con instrucciones de concisión', async () => {
    const client = await connect(okListen, okSpeak);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'ask',
      'end_voice',
      'listen',
      'set_input_mode',
      'set_microphone',
      'speak',
      'start_voice',
    ]);
    expect(client.getInstructions()).toContain('breve');
    expect(client.getInstructions()).not.toContain('/claudoice:converse');
  });

  it('en Claude Code no publica set_input_mode: el host corta la escucha con el transcript', async () => {
    const client = await connect(okListen, okSpeak, undefined, { agent: claudeCodeAgent });

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).not.toContain('set_input_mode');
    // Solo llega en modo escritura, que elige el modelo con start_voice.
    expect(tools.find((tool) => tool.name === 'listen')?.description).toContain('input_paused');
    expect(tools.find((tool) => tool.name === 'listen')?.description).toContain('input: "text"');
    expect(tools.find((tool) => tool.name === 'ask')?.description).toContain('input_paused');
  });

  it('en OpenCode publica set_input_mode para alternar voz y texto', async () => {
    const client = await connect(okListen, okSpeak, undefined, { agent: opencodeAgent });

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain('set_input_mode');
    expect(tools.find((tool) => tool.name === 'listen')?.description).toContain('input_paused');
  });

  it('expone el flujo como prompt MCP sin activar audio ni reservar la voz', async () => {
    const listen = vi.fn(okListen);
    const speak = vi.fn(okSpeak);
    const lock = createMemoryLockHub().lockFor('OpenCode');
    const client = await connect(listen, speak, lock, { agent: opencodeAgent });

    const { prompts } = await client.listPrompts();
    expect(prompts.map((prompt) => prompt.name)).toContain('converse');
    const prompt = await client.getPrompt({ name: 'converse', arguments: { instructions: 'Responda en inglés.' } });
    const content = prompt.messages[0]!.content;
    expect(content.type).toBe('text');
    if (content.type !== 'text') throw new Error('Se esperaba un prompt de texto');
    expect(content.text).toContain('claudoice_listen');
    expect(content.text).toContain('Responda en inglés.');
    expect(content.text).toContain('**Tú:**');
    expect(content.text).not.toContain('**Claude:**');
    expect(await lock.owner()).toBeNull();
    expect(listen).not.toHaveBeenCalled();
    expect(speak).not.toHaveBeenCalled();

    const withoutInstructions = await client.getPrompt({ name: 'converse', arguments: {} });
    expect(withoutInstructions.messages[0]!.content).toMatchObject({
      type: 'text',
      text: expect.not.stringContaining('undefined'),
    });
  });

  it('el transporte utiliza la sesión del host y propaga los argumentos y la señal', async () => {
    const session = {
      start: vi.fn<VoiceSession['start']>(async () => ({
        status: 'busy',
        owner: { label: 'Otra sesión', activeForMinutes: 2 },
      })),
      end: vi.fn<VoiceSession['end']>(async () => {}),
      setInputMode: vi.fn<VoiceSession['setInputMode']>(async () => {}),
      listen: vi.fn<VoiceSession['listen']>(async () => ({ status: 'ok', text: 'hola' })),
      speak: vi.fn<VoiceSession['speak']>(async () => ({ status: 'ok' })),
      ask: vi.fn<VoiceSession['ask']>(async () => ({ status: 'selected', option: 1, label: 'Sí', text: 'sí' })),
      selectMicrophone: vi.fn<VoiceSession['selectMicrophone']>(async (microphone) => ({ status: 'ok', microphone })),
      step: vi.fn<VoiceSession['step']>(),
      interrupt: vi.fn<VoiceSession['interrupt']>(),
    } satisfies VoiceSession;
    const client = await connectServer(createVoiceMcpServer(session, { agent: opencodeAgent }));

    expect(jsonOf(await client.callTool({ name: 'start_voice', arguments: { takeover: true } }))).toEqual({
      status: 'busy',
      owner: { label: 'Otra sesión', activeForMinutes: 2 },
    });
    expect(session.start).toHaveBeenCalledWith({ takeover: true });
    expect(session.start.mock.calls[0]![0]).not.toHaveProperty('input');
    await client.callTool({ name: 'start_voice', arguments: { input: 'text' } });
    expect(session.start).toHaveBeenLastCalledWith(expect.objectContaining({ input: 'text' }));
    await client.callTool({ name: 'listen', arguments: { maxSeconds: 30 } });
    expect(session.listen).toHaveBeenCalledWith({ maxSeconds: 30, signal: expect.any(AbortSignal) });
    await client.callTool({ name: 'speak', arguments: { text: 'Hecho.', listenAfter: false } });
    expect(session.speak).toHaveBeenCalledWith({ text: 'Hecho.', listenAfter: false, signal: expect.any(AbortSignal) });
    await client.callTool({
      name: 'ask',
      arguments: { question: '¿Seguimos?', options: [{ label: 'Sí' }, { label: 'No' }] },
    });
    expect(session.ask).toHaveBeenCalledWith(
      expect.objectContaining({ question: '¿Seguimos?', signal: expect.any(AbortSignal) }),
    );
    await client.callTool({ name: 'end_voice', arguments: {} });
    expect(session.end).toHaveBeenCalledOnce();
    await client.callTool({ name: 'set_microphone', arguments: { name: 'AirPods' } });
    expect(session.selectMicrophone).toHaveBeenCalledWith('AirPods');
  });

  it('con varios micrófonos, start_voice pide elegir y set_microphone lo elige antes de escuchar', async () => {
    const listen = vi.fn(okListen);
    const microphone = createMicrophoneSelection({ list: async () => ['Micrófono del MacBook Air', 'AirPods'] });
    const client = await connectServer(createVoiceServer({ listen, speak: okSpeak, microphone, lockCheckIntervalMs: 5 }));

    expect(jsonOf(await client.callTool({ name: 'start_voice', arguments: {} }))).toEqual({
      status: 'started',
      chooseMicrophone: { available: ['Micrófono del MacBook Air', 'AirPods'] },
    });
    expect(jsonOf(await client.callTool({ name: 'listen', arguments: {} }))).toEqual({
      status: 'choose_microphone',
      available: ['Micrófono del MacBook Air', 'AirPods'],
    });
    expect(listen).not.toHaveBeenCalled();

    expect(jsonOf(await client.callTool({ name: 'set_microphone', arguments: { name: 'iPhone' } }))).toEqual({
      status: 'not_found',
      available: ['Micrófono del MacBook Air', 'AirPods'],
    });
    expect(jsonOf(await client.callTool({ name: 'set_microphone', arguments: { name: 'AirPods' } }))).toEqual({
      status: 'ok',
      microphone: 'AirPods',
    });
    expect(jsonOf(await client.callTool({ name: 'listen', arguments: {} }))).toEqual({ status: 'ok', text: 'hola' });
  });

  it('con input text, start_voice no pide micrófono y no escucha', async () => {
    const listen = vi.fn(okListen);
    const microphone = createMicrophoneSelection({ list: async () => ['Micrófono del MacBook Air', 'AirPods'] });
    const client = await connectServer(createVoiceServer({ listen, speak: okSpeak, microphone, lockCheckIntervalMs: 5 }));

    expect(jsonOf(await client.callTool({ name: 'start_voice', arguments: { input: 'text' } }))).toEqual({
      status: 'started',
    });
    expect(jsonOf(await client.callTool({ name: 'speak', arguments: { text: 'Hecho.' } }))).toEqual({ status: 'ok' });
    expect(jsonOf(await client.callTool({ name: 'listen', arguments: {} }))).toEqual({ status: 'input_paused' });
    expect(listen).not.toHaveBeenCalled();
  });

  it('start_voice rechaza un modo de entrada desconocido', async () => {
    const client = await connect(okListen, okSpeak);

    const outcome = await client
      .callTool({ name: 'start_voice', arguments: { input: 'teclado' } })
      .then((result) => result.isError === true)
      .catch(() => true);

    expect(outcome).toBe(true);
  });

  it('set_microphone sin selección de micrófono devuelve un error de configuración', async () => {
    const client = await connect(okListen, okSpeak);

    const result = await client.callTool({ name: 'set_microphone', arguments: { name: 'AirPods' } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/^\[CONFIG_INVALID\]/);
  });

  describe('mensajes escritos', () => {
    function hostSession() {
      return {
        start: vi.fn<VoiceSession['start']>(async () => ({ status: 'started' })),
        end: vi.fn<VoiceSession['end']>(async () => {}),
        setInputMode: vi.fn<VoiceSession['setInputMode']>(async () => {}),
        listen: vi.fn<VoiceSession['listen']>(async () => ({ status: 'typed' })),
        speak: vi.fn<VoiceSession['speak']>(async () => ({ status: 'ok' })),
        ask: vi.fn<VoiceSession['ask']>(async () => ({ status: 'typed' })),
        selectMicrophone: vi.fn<VoiceSession['selectMicrophone']>(async (microphone) => ({ status: 'ok', microphone })),
      step: vi.fn<VoiceSession['step']>(),
      interrupt: vi.fn<VoiceSession['interrupt']>(),
      } satisfies VoiceSession;
    }
    const schemaOf = async (client: Client, name: string) =>
      (await client.listTools()).tools.find((tool) => tool.name === name)!.inputSchema.properties ?? {};

    it('listen y ask vigilan el transcript que les pasa el hook del host', async () => {
      const session = hostSession();
      const typedInput = { next: vi.fn(async () => {}) };
      const typedInputFor = vi.fn(() => typedInput);
      const client = await connectServer(createVoiceMcpServer(session, { agent: claudeCodeAgent, typedInput: typedInputFor }));

      const listened = await client.callTool({ name: 'listen', arguments: { transcriptPath: '/t/sesion.jsonl' } });
      expect(jsonOf(listened)).toEqual({ status: 'typed' });
      expect(typedInputFor).toHaveBeenCalledWith('/t/sesion.jsonl');
      expect(session.listen).toHaveBeenCalledWith(expect.objectContaining({ typedInput }));

      await client.callTool({
        name: 'ask',
        arguments: { question: '¿Seguimos?', options: [{ label: 'Sí' }, { label: 'No' }], transcriptPath: '/t/sesion.jsonl' },
      });
      expect(session.ask).toHaveBeenCalledWith(expect.objectContaining({ typedInput }));
    });

    it('sin ruta del transcript, la escucha no vigila nada', async () => {
      const session = hostSession();
      const typedInputFor = vi.fn(() => ({ next: async () => {} }));
      const client = await connectServer(createVoiceMcpServer(session, { agent: claudeCodeAgent, typedInput: typedInputFor }));

      await client.callTool({ name: 'listen', arguments: {} });
      expect(typedInputFor).not.toHaveBeenCalled();
      expect(session.listen).toHaveBeenCalledWith(expect.objectContaining({ typedInput: undefined }));
    });

    it('solo publica el argumento si el host sabe avisar de lo escrito', async () => {
      const withHook = await connectServer(
        createVoiceMcpServer(hostSession(), { agent: claudeCodeAgent, typedInput: () => ({ next: async () => {} }) }),
      );
      const without = await connectServer(createVoiceMcpServer(hostSession(), { agent: opencodeAgent }));

      expect(await schemaOf(withHook, 'listen')).toHaveProperty('transcriptPath');
      expect(await schemaOf(withHook, 'ask')).toHaveProperty('transcriptPath');
      expect(await schemaOf(without, 'listen')).not.toHaveProperty('transcriptPath');
      expect(await schemaOf(without, 'ask')).not.toHaveProperty('transcriptPath');
    });
  });

  it('listen devuelve el resultado del caso de uso como JSON y pasa maxSeconds y signal', async () => {
    const requests: ListenRequest[] = [];
    const client = await connect(async (request) => {
      requests.push(request ?? {});
      return { status: 'exit', text: 'adiós' };
    }, okSpeak);

    const result = await client.callTool({ name: 'listen', arguments: { maxSeconds: 30 } });

    expect(result.isError).toBeFalsy();
    expect(jsonOf(result)).toEqual({ status: 'exit', text: 'adiós' });
    expect(requests[0]!.maxSeconds).toBe(30);
    expect(requests[0]!.signal).toBeInstanceOf(AbortSignal);
  });

  it('speak llama al caso de uso con el texto y devuelve {"status":"ok"}', async () => {
    const requests: SpeakRequest[] = [];
    const client = await connect(okListen, async (request) => {
      requests.push(request);
    });

    const result = await client.callTool({ name: 'speak', arguments: { text: 'Listo.' } });

    expect(jsonOf(result)).toEqual({ status: 'ok' });
    expect(requests[0]!.text).toBe('Listo.');
  });

  it('speak deja la escucha armada salvo con listenAfter: false', async () => {
    const armed: string[] = [];
    const listen: Listen = Object.assign(async () => ({ status: 'ok' as const, text: 'hola' }), {
      arm: () => {
        armed.push('arm');
      },
      disarm: () => {},
    });
    const client = await connect(listen, okSpeak);

    await client.callTool({ name: 'speak', arguments: { text: 'Hola.' } });
    await client.callTool({ name: 'speak', arguments: { text: 'Hasta luego.', listenAfter: false } });

    expect(armed).toEqual(['arm']);
  });

  it('ask lee la pregunta con speak, escucha con listen y devuelve la elección como JSON', async () => {
    const spoken: string[] = [];
    const client = await connect(
      async () => ({ status: 'ok', text: 'la de ElevenLabs' }),
      async ({ text }) => {
        spoken.push(text);
      },
    );

    const result = await client.callTool({
      name: 'ask',
      arguments: {
        question: '¿Qué motor usamos?',
        options: [{ label: 'Whisper local', description: 'gratis' }, { label: 'ElevenLabs' }],
        recommended: 1,
      },
    });

    expect(result.isError).toBeFalsy();
    expect(jsonOf(result)).toEqual({ status: 'selected', option: 2, label: 'ElevenLabs', text: 'la de ElevenLabs' });
    expect(spoken).toEqual([
      '¿Qué motor usamos? Uno, Whisper local: gratis. Dos, ElevenLabs. Te recomiendo la opción uno.',
    ]);
  });

  it('ask rechaza preguntas con una sola opción', async () => {
    const client = await connect(okListen, okSpeak);

    const outcome = await client
      .callTool({ name: 'ask', arguments: { question: '¿Sí?', options: [{ label: 'Sí' }] } })
      .then((result) => result.isError === true)
      .catch(() => true);

    expect(outcome).toBe(true);
  });

  it('convierte un VoiceError en un resultado isError con su código', async () => {
    const client = await connect(async () => {
      throw new VoiceError('MODEL_MISSING', 'Descarga el modelo');
    }, okSpeak);

    const result = await client.callTool({ name: 'listen', arguments: {} });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('[MODEL_MISSING] Descarga el modelo');
  });

  it('marca como UNEXPECTED los errores que no son VoiceError', async () => {
    const client = await connect(okListen, async () => {
      throw new Error('boom');
    });

    const result = await client.callTool({ name: 'speak', arguments: { text: 'hola' } });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('[UNEXPECTED] boom');
  });

  it('rechaza textos demasiado largos para speak', async () => {
    let called = false;
    const client = await connect(okListen, async () => {
      called = true;
    });

    const outcome = await client
      .callTool({ name: 'speak', arguments: { text: 'a'.repeat(801) } })
      .then((result) => result.isError === true)
      .catch(() => true);

    expect(outcome).toBe(true);
    expect(called).toBe(false);
  });

  describe('varios chats', () => {
    it('Claude Code y OpenCode comparten la reserva; el que pierde la voz queda en pausa', async () => {
      const hub = createMemoryLockHub();
      const chatA = await connect(okListen, okSpeak, hub.lockFor('Proyecto A'), { agent: claudeCodeAgent });
      const chatB = await connect(okListen, okSpeak, hub.lockFor('Proyecto B'), { agent: opencodeAgent });

      expect(jsonOf(await chatA.callTool({ name: 'start_voice', arguments: {} }))).toEqual({ status: 'started' });
      expect(jsonOf(await chatB.callTool({ name: 'start_voice', arguments: {} }))).toEqual({
        status: 'busy',
        owner: { label: 'Proyecto A', activeForMinutes: 0 },
      });
      expect(jsonOf(await chatB.callTool({ name: 'start_voice', arguments: { takeover: true } }))).toEqual({
        status: 'started',
        tookOverFrom: { label: 'Proyecto A', activeForMinutes: 0 },
      });
      expect(jsonOf(await chatA.callTool({ name: 'listen', arguments: {} }))).toEqual({
        status: 'paused',
        by: { label: 'Proyecto B', activeForMinutes: 0 },
      });
    });

    it('corta la escucha en curso del chat que pierde la voz', async () => {
      const hub = createMemoryLockHub();
      const waitForAbort: Listen = ({ signal } = {}) =>
        new Promise((_, reject) => {
          signal?.addEventListener('abort', () => reject(new VoiceError('ABORTED', 'cancelado')), { once: true });
        });
      const chatA = await connect(waitForAbort, okSpeak, hub.lockFor('Proyecto A'));
      const chatB = await connect(okListen, okSpeak, hub.lockFor('Proyecto B'));
      await chatA.callTool({ name: 'start_voice', arguments: {} });

      const listening = chatA.callTool({ name: 'listen', arguments: {} });
      await new Promise((resolve) => setTimeout(resolve, 30));
      await chatB.callTool({ name: 'start_voice', arguments: { takeover: true } });

      expect(jsonOf(await listening)).toMatchObject({ status: 'paused', by: { label: 'Proyecto B' } });
    });

    it('end_voice libera la voz para el otro chat', async () => {
      const hub = createMemoryLockHub();
      const chatA = await connect(okListen, okSpeak, hub.lockFor('Proyecto A'));
      const chatB = await connect(okListen, okSpeak, hub.lockFor('Proyecto B'));
      await chatA.callTool({ name: 'start_voice', arguments: {} });

      expect(jsonOf(await chatA.callTool({ name: 'end_voice', arguments: {} }))).toEqual({ status: 'ended' });
      expect(jsonOf(await chatB.callTool({ name: 'start_voice', arguments: {} }))).toEqual({ status: 'started' });
    });
  });

  describe('sesión del host', () => {
    function hostSession() {
      return {
        start: vi.fn<VoiceSession['start']>(async () => ({ status: 'started' })),
        end: vi.fn<VoiceSession['end']>(async () => {}),
        setInputMode: vi.fn<VoiceSession['setInputMode']>(async () => {}),
        listen: vi.fn<VoiceSession['listen']>(async () => ({ status: 'no_speech' })),
        speak: vi.fn<VoiceSession['speak']>(async () => ({ status: 'ok' })),
        ask: vi.fn<VoiceSession['ask']>(async () => ({ status: 'no_answer' })),
        selectMicrophone: vi.fn<VoiceSession['selectMicrophone']>(async (microphone) => ({ status: 'ok', microphone })),
        step: vi.fn<VoiceSession['step']>(),
        interrupt: vi.fn<VoiceSession['interrupt']>(),
      } satisfies VoiceSession;
    }

    it('start_voice con sessionId avisa de la sesión antes de empezar', async () => {
      const session = hostSession();
      const onSession = vi.fn((_sessionId: string) => {
        expect(session.start).not.toHaveBeenCalled();
      });
      const client = await connectServer(createVoiceMcpServer(session, { agent: claudeCodeAgent, onSession }));

      await client.callTool({ name: 'start_voice', arguments: { sessionId: 'abc' } });

      expect(onSession).toHaveBeenCalledExactlyOnceWith('abc');
      expect(session.start).toHaveBeenCalledWith({ takeover: undefined });
    });

    it('start_voice sin sessionId no avisa', async () => {
      const onSession = vi.fn();
      const client = await connectServer(createVoiceMcpServer(hostSession(), { agent: claudeCodeAgent, onSession }));

      await client.callTool({ name: 'start_voice', arguments: {} });

      expect(onSession).not.toHaveBeenCalled();
    });

    it('con un host que alterna voz y texto (OpenCode), speak acepta wait y lo pasa a la sesión', async () => {
      const session = hostSession();
      const client = await connectServer(createVoiceMcpServer(session, { agent: opencodeAgent }));

      await client.callTool({ name: 'speak', arguments: { text: 'Hola.', listenAfter: false, wait: true } });

      expect(session.speak).toHaveBeenCalledWith(expect.objectContaining({ text: 'Hola.', wait: true }));
    });

    it('en Claude Code, speak no publica wait', async () => {
      const client = await connectServer(createVoiceMcpServer(hostSession(), { agent: claudeCodeAgent }));
      const speak = (await client.listTools()).tools.find((tool) => tool.name === 'speak')!;

      expect(speak.inputSchema.properties).not.toHaveProperty('wait');
    });

    it('speak dice que devuelve al momento, no que espera a que termine de sonar', async () => {
      const client = await connectServer(createVoiceMcpServer(hostSession(), { agent: claudeCodeAgent }));
      const speak = (await client.listTools()).tools.find((tool) => tool.name === 'speak')!;

      expect(speak.description).not.toContain('Dice el texto en voz alta y espera a que termine de sonar');
      expect(speak.description).toContain('devuelve al momento');
    });
  });
});
