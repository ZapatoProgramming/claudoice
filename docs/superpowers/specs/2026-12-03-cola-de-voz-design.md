# Cola de voz: hablar sin bloquear y narrar cada paso

## Por qué

El 3-12-2026 medimos una respuesta típica (la pregunta "¿hay modelos tipo streaming en lugar de Whisper?"), con
Whisper large-v3-turbo y Qwen3-TTS clonando la voz:

| Parte | Tiempo |
|---|---|
| Silencio que cierra la frase del usuario | 2,0 s |
| Whisper (servidor caliente) | 1,15 s |
| Claude piensa y escribe | 15,2 s |
| Qwen genera el audio entero | 12,7 s |
| Reproducción | 19,0 s |
| **Espera hasta la primera palabra** | **≈ 31 s** |

Hay dos problemas, y el usuario quiere resolver los dos:

1. **`speak` bloquea a Claude mientras suena.** El aviso "Deme un momento…" dejó a Claude parado 11,4 s antes de
   empezar a trabajar. En una tarea con varios avisos, eso se suma.
2. **La primera palabra espera al audio entero.** Qwen genera a 0,67 s por segundo de audio; pidiéndolo frase a
   frase, la primera sonaría en 1–2 s y la reproducción nunca se quedaría sin audio.

Además, el usuario quiere que el asistente **se sienta vivo**: oír en voz, mientras Claude trabaja, los mensajitos que
hoy ve en la consola ("Mido cuánto tarda Whisper…").

## Objetivos

- `speak` encola y devuelve al momento; Claude sigue trabajando mientras suena.
- Las respuestas se generan y reproducen frase a frase: mientras suena una, se genera la siguiente.
- Cada comando (`Bash`) y cada agente que Claude lanza se narra con su descripción, mediante un hook `PreToolUse` que
  la envía por un socket local al servidor de voz.
- Si el usuario escribe mientras suena la cola, se termina la frase en curso y se descarta el resto.
- `listen` y `ask` solo abren el micrófono con la cola vacía.

## No objetivos

- Interrumpir hablando: el micrófono está cerrado mientras suena la cola (se oiría a sí mismo).
- Narrar lecturas, búsquedas, ediciones o el razonamiento de Claude.
- Streaming dentro de una frase (cambiar los servidores de Python de Qwen, Kokoro o F5-TTS).
- Un proceso único, compartido por todas las sesiones, dueño de la cola y del altavoz.
- Alimentar el canal desde OpenCode. El canal es genérico, pero por ahora solo lo usan los hooks de Claude Code.

## Anti-objetivos (fracaso aunque funcione)

- Que el hook retrase o rompa cualquier herramienta, haya o no conversación por voz.
- Que se narre una sesión que no tiene la voz.
- Que se cuente un paso que ya pasó.
- Que el micrófono grabe la voz de Claude.
- Que instalar o actualizar exija un paso nuevo: sigue bastando `/plugin` y `/claudoice:setup`.

## Restricciones

- Claudoice es solo para macOS (`afplay`, avfoundation): un socket Unix vale.
- Claude Code lanza el hook en un proceso nuevo por cada llamada a herramienta, en todas las sesiones. Sin
  conversación por voz activa debe salir sin arrancar Node.
- El prompt de `/claudoice:converse` se genera desde `src/conversation/prompt.ts` con `npm run build`.
- Cada versión publicada sube la versión del plugin (0.7.0 → 0.8.0), para que los plugins instalados detecten la
  actualización.

## Enfoques

Decisiones del usuario en la conversación:

- **Qué se oye mientras Claude trabaja**: cada paso (elegido) frente a un aviso por objetivo que no bloquee. Cada paso
  exige el hook y el canal, pero es lo que da la sensación de asistente vivo.
- **Si el usuario escribe mientras suena**: terminar la frase en curso y descartar el resto (elegido) frente a cortar
  en seco, que puede dejar media palabra y suena a fallo.
- **Canal entre el hook y el servidor**:
  - **A. Socket Unix por servidor, anunciado en `voice.lock` (elegido).** Falla al instante si el servidor no está,
    sin puertos que choquen, permisos de archivo. Reutiliza el archivo que ya decide qué sesión habla.
  - B. Puerto HTTP local con token en `voice.lock`: se prueba con `curl`, pero cualquier programa local llega al
    puerto y son más piezas.
  - C. Carpeta buzón vigilada: la más simple, pero la vigilancia de carpetas de macOS agrupa o repite eventos y
    añade retraso.
  - Descartado: un proceso único para todas las sesiones. Sería lo más escalable, pero obliga a rehacer la reserva de
    la voz, que hoy ya resuelve quién habla.

En todos los casos la cola, la partición en frases y la reproducción viven en el servidor MCP de cada sesión, en
`src/core`, así que valen para todos los proveedores de voz.

## Diseño

Lo marcado *(propuesta)* son decisiones de Claude que el usuario puede corregir.

### Cola de voz (núcleo)

Un módulo nuevo del núcleo, entre la sesión y el TTS/reproductor, sustituye al `speak` en serie de
`src/core/speak.ts`.

- **Elementos**: respuestas (de `speak` y de la pregunta de `ask`) y pasos (del canal). Una respuesta se parte en
  frases; un paso es una sola frase.
- **Orden**: en el orden de llegada. *(propuesta)* Se genera como mucho una frase por delante de la que suena, para no
  gastar el TTS en audio que quizá se descarte.
- **Pasos descartables** *(propuesta)*: al llegarle el turno de generarse, y otra vez antes de sonar, un paso se
  descarta si hay otro paso más nuevo pendiente, si hay una respuesta pendiente, o si lleva más de 8 s en la cola.
  También se descarta mientras `listen` o `ask` escuchan (un agente en segundo plano podría seguir lanzando
  comandos).
- **Respuestas**: nunca se descartan, salvo por interrupción o pausa.
- **Interrupción**: la frase que suena termina; todo lo pendiente (respuestas, pasos y audio ya generado) se
  descarta.
- **Pausa** (otra sesión toma la voz): se corta al momento, como hoy, porque la otra sesión necesita el altavoz. La
  cola reproduce bajo la misma vigilancia de la reserva que hoy aplica a cada operación.
- **Vaciado**: la cola expone cuándo queda vacía y en silencio, con la pausa de 100 ms que hoy hace `speak` para que
  el micrófono no capte la cola del audio.
- **Errores**: si falla la síntesis o la reproducción, ese elemento se descarta y el error se guarda; la siguiente
  operación de voz (`speak`, `listen`, `ask`, `end_voice`) lo devuelve una vez.

### Partir en frases

En el núcleo, independiente del proveedor. Corta tras `.`, `?`, `!`, `…` y saltos de línea, conservando la
puntuación. No corta números (`0,67`, `3.5`) ni abreviaturas comunes (`Sr.`, `etc.`). Los fragmentos muy cortos se
unen al siguiente, salvo la primera frase: que la primera sea corta acelera la primera palabra. El umbral se ajusta
probando con Qwen, que con textos muy cortos puede generar audio raro.

### Sesión y herramientas MCP

- **`speak`**: descarta lo armado en el micrófono, encola la respuesta y devuelve `{"status":"ok"}` al momento (o
  `paused`, o el error pendiente). Con `listenAfter`, el micrófono se arma y suena la señal cuando la cola se vacía,
  no cuando `speak` devuelve.
- **`listen`**: espera a que la cola se vacíe y sigue como hoy.
- **`ask`**: espera a que la cola se vacíe, encola la pregunta, espera a que suene entera y escucha. Para Claude sigue
  siendo bloqueante, como hoy.
- **`end_voice`** *(propuesta)*: espera a que la cola se vacíe (la despedida) antes de soltar la voz, con un límite de
  30 s.
- **Recomponer la sesión** al cambiar el `.env` solo ocurre con la cola vacía, igual que hoy con una operación en
  curso.
- Las descripciones de las herramientas en `src/mcp/server.ts` dejan de decir que `speak` espera a que termine de
  sonar.
- La conversación nativa de OpenCode no cambia: `listen` ya espera a la cola.

### Canal: socket local

- *(propuesta)* El socket existe solo mientras el servidor tiene la voz. Al reservarla, el servidor abre un socket Unix
  en `~/.cache/claudoice/channels/<id de la reserva>.sock` (permisos 0600) y añade su ruta al registro de
  `voice.lock`. Al soltarla (también cuando otra sesión se la quita), lo cierra y lo borra. Al reservar, borra los
  sockets de servidores que ya no viven.
- Un `voice.lock` sin ruta de socket (una versión anterior del plugin tiene la voz) significa que no hay canal.
- **Protocolo**: una línea JSON por conexión, sin respuesta:
  - `{"v":1,"session":"<session_id>","type":"step","text":"…"}`
  - `{"v":1,"session":"<session_id>","type":"interrupt"}`
- **Sesión**: el hook `PreToolUse` que hoy añade `transcriptPath` a `listen` y `ask` añade también el `session_id`
  de Claude Code a `start_voice`. El servidor ignora los mensajes de otra sesión, y los pasos mientras no conozca la
  suya.

### Hooks de Claude Code

- **Paso**: `PreToolUse` con matcher para `Bash` y `Agent`. Toma `tool_input.description`; sin descripción, no hace
  nada. *(propuesta)* Recorta el texto a 150 caracteres. Los comandos de los agentes que lanza Claude llegan con el
  mismo `session_id` y también se narran.
- **Interrupción**: `UserPromptSubmit` envía `interrupt`.
- Los dos empiezan con una comprobación en `sh`: si no existe `~/.cache/claudoice/voice.lock` (ruta fija,
  `DEFAULT_LOCK_PATH`), salen sin arrancar Node. Mientras otra sesión tiene la voz, el hook sí arranca Node para
  comparar la sesión: ese coste (decenas de ms por comando) se mide en la prueba 6. Con Node, leen
  el registro; si no hay socket, salen. *(propuesta)* Conexión y envío con un límite de 300 ms.
- Nunca escriben en la salida, nunca devuelven error y nunca cambian la entrada de la herramienta.

### Instrucciones de la conversación (`src/conversation/prompt.ts`)

- `speak` devuelve al momento: Claude sigue trabajando, y `listen` espera a que termine de sonar lo encolado.
- Mientras la voz esté activa, la descripción de cada comando y de cada agente se escribe en español, en una frase
  corta que se pueda oír y que nombre el objetivo: "Mido cuánto tarda Whisper", no "Run stt_time.py".
- Se mantiene un aviso al empezar un trabajo largo, que ya no bloquea.

## Pruebas

**Automáticas (vitest, con dobles):** orden de la cola y generación de una frase por delante; las tres reglas de
descarte de pasos; interrupción (termina la frase, descarta el resto); `listen` y `ask` esperan a la cola;
`listenAfter` arma el micrófono al vaciarse; errores devueltos en la siguiente operación; partición en frases
(números, abreviaturas, fragmentos cortos); el hook sale sin socket, sin descripción y con otra sesión; el servidor
ignora mensajes de otra sesión; limpieza de sockets huérfanos.

**Las ejecuta el usuario:**

1. Repetir la medición de la pregunta del streaming: la primera palabra suena en 2 s o menos desde `speak`.
2. Escuchar el silencio entre frases que deja `afplay`. *(propuesta)* Si molesta (más de unos 300 ms), un reproductor
   continuo es un cambio aparte.
3. En una tarea con varios comandos, oír los pasos y que ninguno llegue tarde.
4. Escribir mientras suena: termina la frase y calla.
5. Con la voz en otra sesión, los comandos de esta no se narran.
6. Sin conversación por voz, un comando no tarda más que antes (el hook sale en `sh`).

## Lo que queda al builder

Nombres de módulos, el umbral de fragmentos cortos, el reparto exacto entre `speech-queue` y la sesión, y cómo se
reutiliza la vigilancia de la reserva para la reproducción en segundo plano.
