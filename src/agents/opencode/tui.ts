import type { TuiPlugin, TuiPluginModule, TuiPromptProps, TuiPromptRef } from '@opencode-ai/plugin/tui';
import { createComponent, createRenderEffect, createRoot, createSignal, onCleanup } from 'solid-js';
import { createNativeConversation, type NativeConversation } from '../../core/native-conversation.js';
import { messageOf } from '../../core/errors.js';
import type { MicrophoneChoice } from '../../core/microphone.js';
import { connectVoiceBridge, type OpenCodeVoiceBridge } from './bridge.js';
import { spokenText } from './spoken-text.js';

const ACTIVATION_PROMPT = [
  'He activado el modo conversación de Claudoice en este chat.',
  'Responde de forma breve y directa, normalmente en 1–3 frases, salvo que pida más detalle.',
  'Usa el tono de JARVIS: sereno, competente, cortés y con ingenio discreto. Tráteme de usted.',
  'Puedo hablar o escribir en el mismo cuadro de entrada. El plugin convierte la voz en mensajes normales y lee tus respuestas al terminar.',
  'No llames a herramientas de voz ni mantengas un bucle de listen: el plugin controla el micrófono y el audio. Termina cada turno normalmente para que pueda responder.',
  'Los detalles técnicos y el código pueden quedar escritos; empieza por una explicación breve que tenga sentido al oírla.',
  'Para empezar, saluda con «A su servicio. ¿En qué puedo ayudarle?» y espera mi siguiente mensaje.',
].join(' ');

interface Editor {
  readonly sessionID?: string;
  readonly ref: TuiPromptRef;
  readonly visible: boolean;
  readonly disabled: boolean;
}

interface ActiveConversation {
  readonly sessionID: string;
  readonly controller: NativeConversation;
  readonly readMessages: Set<string>;
  lastCompletedUserID?: string;
}

const tui: TuiPlugin = async (api, options) => {
  if (!api.slots || !api.ui.Prompt || !api.keymap) {
    throw new Error('Claudoice requiere la API TUI de OpenCode 1.18.31 o posterior.');
  }
  const nodeBinary = typeof options?.nodeBinary === 'string' ? options.nodeBinary : 'node';
  const [editor, setEditor] = createSignal<Editor>();
  const [active, setActive] = createSignal<ActiveConversation>();
  let starting: AbortController | undefined;
  let pendingSubmit: { sessionID: string; complete: () => void; cancel: () => void } | undefined;

  const notice = (message: string) => api.ui.toast({ title: 'Claudoice', message, variant: 'info' });
  const report = (error: unknown) => {
    if (!api.lifecycle.signal.aborted) api.ui.toast({ title: 'Claudoice', message: messageOf(error), variant: 'error' });
  };
  const currentSession = () => {
    const route = api.route.current;
    return route.name === 'session' && typeof route.params?.sessionID === 'string' ? route.params.sessionID : undefined;
  };

  function submitted(sessionID?: string) {
    const current = active();
    if (current && current.sessionID === sessionID) current.controller.submitted();
    if (pendingSubmit && pendingSubmit.sessionID === sessionID) pendingSubmit.complete();
  }

  /** Delega en el editor real: conserva historial, pegado, referencias, modelo y agente elegidos. */
  function prompt(props: TuiPromptProps) {
    const [ref, setRef] = createSignal<TuiPromptRef>();
    createRenderEffect(() => {
      const current = ref();
      if (current) setEditor({
        ref: current,
        sessionID: props.sessionID,
        visible: props.visible !== false,
        disabled: props.disabled === true,
      });
    });
    onCleanup(() => {
      if (editor()?.ref === ref()) setEditor(undefined);
    });
    return createComponent(api.ui.Prompt, {
      get sessionID() { return props.sessionID; },
      get visible() { return props.visible; },
      get disabled() { return props.disabled; },
      get right() { return props.right; },
      ref(value) { setRef(value); props.ref?.(value); },
      onSubmit() { submitted(props.sessionID); props.onSubmit?.(); },
    });
  }

  api.slots.register({
    slots: {
      home_prompt(_context, props) {
        return prompt({
          ref: props.ref,
          get right() { return createComponent(api.ui.Slot, { name: 'home_prompt_right' }); },
        });
      },
      session_prompt(_context, props) {
        return prompt({
          get sessionID() { return props.session_id; },
          get visible() { return props.visible; },
          get disabled() { return props.disabled; },
          get ref() { return props.ref; },
          get onSubmit() { return props.on_submit; },
          get right() {
            return createComponent(api.ui.Slot, { name: 'session_prompt_right', get session_id() { return props.session_id; } });
          },
        });
      },
    },
  });

  async function stop(): Promise<void> {
    starting?.abort();
    pendingSubmit?.cancel();
    const current = active();
    if (!current) return;
    setActive(undefined);
    await current.controller.stop();
  }

  function syncActiveState() {
    const current = active();
    if (!current) return;
    const sessionID = currentSession();
    if (sessionID !== current.sessionID) {
      void stop().catch(report);
      return;
    }
    const input = editor();
    const status = api.state.session.status(sessionID);
    current.controller.update({
      available: input?.sessionID === sessionID && input.visible && !input.disabled &&
        !api.ui.dialog.open && api.state.session.permission(sessionID).length === 0 &&
        api.state.session.question(sessionID).length === 0,
      draft: !!input && (input.ref.current.input.length > 0 || input.ref.current.parts.length > 0),
      busy: status !== undefined && status.type !== 'idle',
    });
  }

  const dispose = createRoot((dispose) => {
    createRenderEffect(syncActiveState);
    return dispose;
  });
  // TuiPromptRef.current es un valor mutable en la API pública; el sondeo hace que escribir en el editor
  // detenga el micrófono aunque el host no notifique cada cambio del borrador como una señal de Solid.
  const stateTimer = setInterval(syncActiveState, 50);

  function sendText(sessionID: string, text: string): Promise<void> {
    const input = editor();
    if (!input || input.sessionID !== sessionID || currentSession() !== sessionID ||
        input.disabled || !input.visible || input.ref.current.input || input.ref.current.parts.length) {
      return Promise.reject(new Error('El editor cambió antes de enviar la voz. Su borrador se ha conservado.'));
    }
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        if (pendingSubmit === pending) pendingSubmit = undefined;
        if (error) reject(error);
        else resolve();
      };
      const pending = {
        sessionID,
        complete: () => finish(),
        cancel: () => finish(new Error('Envío de voz cancelado.')),
      };
      const timer = setTimeout(() => finish(new Error('El editor no envió el mensaje; sigue en el borrador.')), 5_000);
      pendingSubmit = pending;
      input.ref.set({ input: text, parts: [] });
      input.ref.submit();
    });
  }

  function turnEnded(sessionID: string) {
    const current = active();
    if (!current || current.sessionID !== sessionID) return;
    const messages = api.state.session.messages(sessionID);
    const user = messages.findLast((message) => message.role === 'user');
    if (!user || current.lastCompletedUserID === user.id) return;
    const response = messages.findLast((message) => message.role === 'assistant' &&
      message.parentID === user?.id && !message.summary && message.time.completed !== undefined &&
      message.finish !== 'tool-calls');
    // El evento de idle puede llegar antes de que la TUI haya incorporado el mensaje final.
    if (!response) return;
    current.lastCompletedUserID = user.id;
    let text = '';
    if (response && !current.readMessages.has(response.id)) {
      current.readMessages.add(response.id);
      text = spokenText(api.state.part(response.id)
        .flatMap((part) => part.type === 'text' && !part.ignored && !part.synthetic ? [part.text] : []).join('\n'));
    }
    current.controller.turnEnded(text);
  }

  api.event.on('session.status', (event) => {
    if (event.properties.status.type === 'idle') queueMicrotask(() => turnEnded(event.properties.sessionID));
  });
  api.event.on('message.updated', (event) => {
    const message = event.properties.info;
    if (message.role === 'assistant' && message.time.completed !== undefined) {
      queueMicrotask(() => {
        if (api.state.session.status(message.sessionID)?.type === 'idle') turnEnded(message.sessionID);
      });
    }
  });
  api.event.on('session.error', (event) => {
    if (active()?.sessionID === event.properties.sessionID) void stop().catch(report);
  });
  api.event.on('session.deleted', (event) => {
    if (active()?.sessionID === event.properties.info.id) void stop().catch(report);
  });

  async function waitForEditor(sessionID: string, signal: AbortSignal) {
    const deadline = Date.now() + 5_000;
    while (editor()?.sessionID !== sessionID) {
      signal.throwIfAborted();
      if (Date.now() > deadline) throw new Error('No se pudo conectar al cuadro de entrada nativo.');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  function confirmTakeover(label: string, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (accepted: boolean) => {
        if (done) return;
        done = true;
        signal.removeEventListener('abort', abort);
        api.ui.dialog.clear();
        resolve(accepted);
      };
      const abort = () => finish(false);
      if (signal.aborted) return finish(false);
      signal.addEventListener('abort', abort, { once: true });
      api.ui.dialog.replace(() => createComponent(api.ui.DialogConfirm, {
        title: 'La voz está ocupada',
        message: `La está usando ${label}. ¿Pausarla allí y continuar aquí?`,
        onConfirm: () => finish(true),
        onCancel: () => finish(false),
      }), () => finish(false));
    });
  }

  /** Sin micrófono elegido Claudoice no escucha: se pregunta en un diálogo, nunca por voz. */
  function chooseMicrophone(choice: MicrophoneChoice, signal: AbortSignal): Promise<string | undefined> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (name?: string) => {
        if (done) return;
        done = true;
        signal.removeEventListener('abort', abort);
        api.ui.dialog.clear();
        resolve(name);
      };
      const abort = () => finish();
      if (signal.aborted) return finish();
      signal.addEventListener('abort', abort, { once: true });
      const DialogSelect = api.ui.DialogSelect<string>;
      api.ui.dialog.replace(() => createComponent(DialogSelect, {
        title: choice.lost ? `Se ha desconectado ${choice.lost}. ¿Qué micrófono uso?` : '¿Qué micrófono uso?',
        options: choice.available.map((name) => ({
          title: name,
          value: name,
          ...(name === choice.last ? { description: 'El de la última vez' } : {}),
        })),
        current: choice.last,
        onSelect: (option) => finish(option.value),
      }), () => finish());
    });
  }

  async function toggle() {
    api.ui.dialog.clear();
    const input = editor();
    if (/^\/claudoice(?::converse|-stop)?\s*$/.test(input?.ref.current.input ?? '')) input?.ref.reset();
    if (active() || starting) {
      await stop();
      notice('Modo conversación desactivado.');
      return;
    }
    if (input?.ref.current.input || input?.ref.current.parts.length) {
      notice('Envíe o guarde el borrador antes de activar el modo conversación.');
      return;
    }
    const controller = new AbortController();
    starting = controller;
    const signal = AbortSignal.any([controller.signal, api.lifecycle.signal]);
    let bridge: OpenCodeVoiceBridge | undefined;
    let handedOff = false;
    try {
      let sessionID = currentSession();
      if (!sessionID) {
        const created = await api.client.session.create({}, { signal, throwOnError: true });
        if (!created.data) throw new Error('OpenCode no creó la conversación.');
        sessionID = created.data.id;
        api.route.navigate('session', { sessionID });
      }
      const id = sessionID;
      await waitForEditor(id, signal);
      if (api.state.session.status(id)?.type && api.state.session.status(id)?.type !== 'idle') {
        notice('Espere a que termine la respuesta actual para activar la conversación.');
        return;
      }
      bridge = await connectVoiceBridge(api.state.path.directory, nodeBinary, signal);
      await bridge.setInputMode('text');
      let result = await bridge.start();
      if (result.status === 'busy') {
        if (!await confirmTakeover(result.owner.label, signal)) return;
        result = await bridge.start(true);
      }
      if (result.status !== 'started') throw new Error('No se pudo reservar la voz.');
      if (result.chooseMicrophone) {
        const name = await chooseMicrophone(result.chooseMicrophone, signal);
        const selected = name ? await bridge.selectMicrophone(name) : undefined;
        if (selected?.status !== 'ok') {
          await bridge.end();
          if (name) notice(`${name} ya no está conectado. Vuelva a activar /claudoice para elegir otro.`);
          return;
        }
      }
      signal.throwIfAborted();
      if (currentSession() !== id) throw new Error('La conversación cambió durante el arranque.');

      const conversation = createNativeConversation({
        voice: bridge,
        sendText: (text) => sendText(id, text),
        onError: report,
        onPaused: () => notice('Otra conversación tomó la voz. Use /claudoice para retomarla.'),
        chooseMicrophone,
      });
      conversation.submitted();
      const current: ActiveConversation = {
        sessionID: id,
        controller: conversation,
        readMessages: new Set(api.state.session.messages(id).map((message) => message.id)),
        lastCompletedUserID: api.state.session.messages(id).findLast((message) => message.role === 'user')?.id,
      };
      handedOff = true;
      setActive(current);
      void conversation.finished.then(() => {
        if (active() === current) {
          setActive(undefined);
          notice('Modo conversación finalizado.');
        }
      });
      await sendText(id, ACTIVATION_PROMPT);
      notice('Modo conversación activo. Escribir pausa el micro; /claudoice lo desactiva.');
    } catch (error) {
      if (!signal.aborted) report(error);
      if (handedOff) await stop();
    } finally {
      if (!handedOff) await bridge?.close();
      if (starting === controller) starting = undefined;
    }
  }

  api.keymap.registerLayer({
    commands: [
      {
        name: 'claudoice.toggle', title: 'Activar/desactivar conversación por voz', category: 'Claudoice',
        namespace: 'palette', slashName: 'claudoice', slashAliases: ['claudoice:converse'],
        run: () => { void toggle().catch(report); },
      },
      {
        name: 'claudoice.stop', title: 'Terminar conversación por voz', category: 'Claudoice',
        namespace: 'palette', slashName: 'claudoice-stop',
        run: () => { api.ui.dialog.clear(); void stop().then(() => notice('Modo conversación desactivado.')).catch(report); },
      },
    ],
  });
  api.lifecycle.onDispose(async () => {
    clearInterval(stateTimer);
    dispose();
    await stop();
  });
};

export default { id: 'claudoice.voice', tui } satisfies TuiPluginModule;
