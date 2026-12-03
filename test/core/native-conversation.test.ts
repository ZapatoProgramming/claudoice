import { describe, expect, it, vi } from 'vitest';
import type { NativeVoice } from '../../src/core/native-conversation.js';
import { NO_MICROPHONE_MESSAGE, createNativeConversation } from '../../src/core/native-conversation.js';

type ListenResult = Awaited<ReturnType<NativeVoice['listen']>>;

function fakeVoice() {
  const modes: string[] = [];
  const waits: Array<{
    resolve: (result: ListenResult) => void;
    reject: (error: unknown) => void;
  }> = [];
  const listen = vi.fn<NativeVoice['listen']>(({ signal } = {}) => new Promise<ListenResult>((resolve, reject) => {
    waits.push({ resolve, reject });
    signal?.addEventListener('abort', () => reject(new Error('captura cancelada')), { once: true });
  }));
  const speak = vi.fn<NativeVoice['speak']>(async () => ({ status: 'ok' }));
  const setInputMode = vi.fn<NativeVoice['setInputMode']>(async (mode) => {
    modes.push(mode);
  });
  const end = vi.fn<NativeVoice['end']>(async () => {});
  const close = vi.fn(async () => {});
  const selectMicrophone = vi.fn<NativeVoice['selectMicrophone']>(async (name) => ({ status: 'ok', microphone: name }));
  const voice: NativeVoice = { listen, speak, setInputMode, end, close, selectMicrophone };

  return {
    voice,
    modes,
    listen,
    speak,
    selectMicrophone,
    resolveNext(result: ListenResult) {
      waits.shift()?.resolve(result);
    },
    rejectNext(error: unknown) {
      waits.shift()?.reject(error);
    },
  };
}

async function waitFor(check: () => void): Promise<void> {
  await vi.waitFor(check, { timeout: 1_000, interval: 5 });
}

const available = { available: true, draft: false, busy: false } as const;

describe('createNativeConversation', () => {
  it('cierra y cancela la captura cuando aparece un borrador', async () => {
    const fake = fakeVoice();
    const sendText = vi.fn(async () => {});
    const conversation = createNativeConversation({
      voice: fake.voice,
      sendText,
      onError: vi.fn(),
      onPaused: vi.fn(),
    });
    conversation.update(available);

    await waitFor(() => expect(fake.listen).toHaveBeenCalledOnce());
    conversation.update({ ...available, draft: true });
    fake.resolveNext({ status: 'ok', text: 'llega tarde' });

    await waitFor(() => expect(fake.modes).toContain('text'));
    expect(sendText).not.toHaveBeenCalled();

    await conversation.stop();
    expect(fake.voice.end).toHaveBeenCalledOnce();
    expect(fake.voice.close).toHaveBeenCalledOnce();
  });

  it('envía una transcripción como mensaje y lee la respuesta terminada', async () => {
    const fake = fakeVoice();
    const sendText = vi.fn(async () => {});
    const conversation = createNativeConversation({
      voice: fake.voice,
      sendText,
      onError: vi.fn(),
      onPaused: vi.fn(),
    });
    conversation.update(available);

    await waitFor(() => expect(fake.listen).toHaveBeenCalledOnce());
    fake.resolveNext({ status: 'ok', text: '¿Qué cambió?' });
    await waitFor(() => expect(sendText).toHaveBeenCalledWith('¿Qué cambió?'));

    conversation.turnEnded('He corregido la integración.');
    await waitFor(() => expect(fake.speak).toHaveBeenCalledWith(expect.objectContaining({
      text: 'He corregido la integración.',
      listenAfter: false,
      wait: true,
    })));
    await waitFor(() => expect(fake.listen).toHaveBeenCalledTimes(2));

    await conversation.stop();
  });

  it('despide y libera la sesión cuando el usuario pide salir', async () => {
    const fake = fakeVoice();
    const onPaused = vi.fn();
    const conversation = createNativeConversation({
      voice: fake.voice,
      sendText: vi.fn(async () => {}),
      onError: vi.fn(),
      onPaused,
    });
    conversation.update(available);

    await waitFor(() => expect(fake.listen).toHaveBeenCalledOnce());
    fake.resolveNext({ status: 'exit', text: 'salir' });
    await conversation.finished;

    expect(fake.speak).toHaveBeenCalledWith(expect.objectContaining({
      text: 'Aquí estaré cuando me necesite.',
      listenAfter: false,
      wait: true,
    }));
    expect(onPaused).not.toHaveBeenCalled();
    expect(fake.voice.end).toHaveBeenCalledOnce();
    expect(fake.voice.close).toHaveBeenCalledOnce();
  });

  it('avisa y libera la sesión si otra conversación toma la voz', async () => {
    const fake = fakeVoice();
    const onPaused = vi.fn();
    const conversation = createNativeConversation({
      voice: fake.voice,
      sendText: vi.fn(async () => {}),
      onError: vi.fn(),
      onPaused,
    });
    conversation.update(available);

    await waitFor(() => expect(fake.listen).toHaveBeenCalledOnce());
    fake.resolveNext({ status: 'paused' });
    await conversation.finished;

    expect(onPaused).toHaveBeenCalledOnce();
    expect(fake.voice.end).toHaveBeenCalledOnce();
    expect(fake.voice.close).toHaveBeenCalledOnce();
  });

  describe('elección del micrófono', () => {
    it('pregunta qué micrófono usar, lo elige y vuelve a escuchar', async () => {
      const fake = fakeVoice();
      const chooseMicrophone = vi.fn(async () => 'Micrófono del MacBook Air');
      const conversation = createNativeConversation({
        voice: fake.voice,
        sendText: vi.fn(async () => {}),
        onError: vi.fn(),
        onPaused: vi.fn(),
        chooseMicrophone,
      });
      conversation.update(available);

      await waitFor(() => expect(fake.listen).toHaveBeenCalledOnce());
      fake.resolveNext({ status: 'choose_microphone', available: ['Micrófono del MacBook Air', 'iPhone'], lost: 'AirPods' });

      await waitFor(() => expect(fake.selectMicrophone).toHaveBeenCalledWith('Micrófono del MacBook Air'));
      expect(chooseMicrophone).toHaveBeenCalledWith(
        { status: 'choose_microphone', available: ['Micrófono del MacBook Air', 'iPhone'], lost: 'AirPods' },
        expect.any(AbortSignal),
      );
      await waitFor(() => expect(fake.listen).toHaveBeenCalledTimes(2));

      await conversation.stop();
    });

    it('si solo queda un micrófono, lo elige sin preguntar', async () => {
      const fake = fakeVoice();
      const chooseMicrophone = vi.fn(async () => undefined);
      const conversation = createNativeConversation({
        voice: fake.voice,
        sendText: vi.fn(async () => {}),
        onError: vi.fn(),
        onPaused: vi.fn(),
        chooseMicrophone,
      });
      conversation.update(available);

      await waitFor(() => expect(fake.listen).toHaveBeenCalledOnce());
      fake.resolveNext({ status: 'choose_microphone', available: ['Micrófono del MacBook Air'], lost: 'AirPods' });

      await waitFor(() => expect(fake.selectMicrophone).toHaveBeenCalledWith('Micrófono del MacBook Air'));
      expect(chooseMicrophone).not.toHaveBeenCalled();
      await waitFor(() => expect(fake.listen).toHaveBeenCalledTimes(2));

      await conversation.stop();
    });

    it('vuelve a preguntar con los que hay si el elegido ya no está conectado', async () => {
      const fake = fakeVoice();
      fake.selectMicrophone
        .mockResolvedValueOnce({ status: 'not_found', available: ['Micrófono del MacBook Air', 'Teams'] })
        .mockResolvedValueOnce({ status: 'ok', microphone: 'Teams' });
      const chooseMicrophone = vi.fn<(choice: { available: readonly string[] }) => Promise<string | undefined>>()
        .mockResolvedValueOnce('iPhone')
        .mockResolvedValueOnce('Teams');
      const conversation = createNativeConversation({
        voice: fake.voice,
        sendText: vi.fn(async () => {}),
        onError: vi.fn(),
        onPaused: vi.fn(),
        chooseMicrophone,
      });
      conversation.update(available);

      await waitFor(() => expect(fake.listen).toHaveBeenCalledOnce());
      fake.resolveNext({ status: 'choose_microphone', available: ['Micrófono del MacBook Air', 'iPhone'] });

      await waitFor(() => expect(fake.selectMicrophone).toHaveBeenCalledWith('Teams'));
      expect(chooseMicrophone).toHaveBeenLastCalledWith({ available: ['Micrófono del MacBook Air', 'Teams'] }, expect.any(AbortSignal));
      await waitFor(() => expect(fake.listen).toHaveBeenCalledTimes(2));

      await conversation.stop();
    });

    it('termina la conversación si el usuario no elige ninguno', async () => {
      const fake = fakeVoice();
      const conversation = createNativeConversation({
        voice: fake.voice,
        sendText: vi.fn(async () => {}),
        onError: vi.fn(),
        onPaused: vi.fn(),
        chooseMicrophone: async () => undefined,
      });
      conversation.update(available);

      await waitFor(() => expect(fake.listen).toHaveBeenCalledOnce());
      fake.resolveNext({ status: 'choose_microphone', available: ['Micrófono del MacBook Air', 'iPhone'] });
      await conversation.finished;

      expect(fake.selectMicrophone).not.toHaveBeenCalled();
      expect(fake.voice.end).toHaveBeenCalledOnce();
    });

    it('sin ningún micrófono conectado, avisa del error y termina', async () => {
      const fake = fakeVoice();
      const onError = vi.fn();
      const conversation = createNativeConversation({
        voice: fake.voice,
        sendText: vi.fn(async () => {}),
        onError,
        onPaused: vi.fn(),
        chooseMicrophone: vi.fn(async () => 'x'),
      });
      conversation.update(available);

      await waitFor(() => expect(fake.listen).toHaveBeenCalledOnce());
      fake.resolveNext({ status: 'choose_microphone', available: [], lost: 'AirPods' });
      await conversation.finished;

      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: NO_MICROPHONE_MESSAGE }));
      expect(fake.voice.end).toHaveBeenCalledOnce();
    });

    it('al detenerla, cancela la pregunta del micrófono', async () => {
      const fake = fakeVoice();
      const signals: AbortSignal[] = [];
      const conversation = createNativeConversation({
        voice: fake.voice,
        sendText: vi.fn(async () => {}),
        onError: vi.fn(),
        onPaused: vi.fn(),
        chooseMicrophone: (_choice, signal) => {
          signals.push(signal);
          return new Promise((resolve) => signal.addEventListener('abort', () => resolve(undefined), { once: true }));
        },
      });
      conversation.update(available);

      await waitFor(() => expect(fake.listen).toHaveBeenCalledOnce());
      fake.resolveNext({ status: 'choose_microphone', available: ['Micrófono del MacBook Air', 'iPhone'] });
      await waitFor(() => expect(signals).toHaveLength(1));

      await conversation.stop();
      expect(signals[0]!.aborted).toBe(true);
      expect(fake.selectMicrophone).not.toHaveBeenCalled();
    });
  });
});
