import { describe, expect, it, vi } from 'vitest';
import type { NativeVoice } from '../../src/core/native-conversation.js';
import { createNativeConversation } from '../../src/core/native-conversation.js';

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
  const voice: NativeVoice = { listen, speak, setInputMode, end, close };

  return {
    voice,
    modes,
    listen,
    speak,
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
});
