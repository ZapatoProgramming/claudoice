---
description: Conversación por voz con Claude (escucha → responde en voz → vuelve a escuchar)
allowed-tools: mcp__plugin_claudoice_claudoice__start_voice, mcp__plugin_claudoice_claudoice__end_voice, mcp__plugin_claudoice_claudoice__listen, mcp__plugin_claudoice_claudoice__speak, mcp__plugin_claudoice_claudoice__ask
---

Entra en modo conversación por voz con el usuario y mantenlo hasta que pida salir.

## Inicio: reservar la voz

Solo un chat puede usar la voz a la vez. Antes de nada, llama a `start_voice`:

- `started`: la voz es tuya. Ve a **Saludo**.
- `busy`: otro chat la está usando (`owner.label`, activo desde hace `owner.activeForMinutes` minutos). **No llames a `listen`, `speak` ni `ask`**: el micrófono del otro chat está abierto y oiría lo que digas. Pregunta por texto con el selector de preguntas de la terminal (aquí sí se usa, porque la voz todavía no es tuya): "La conversación por voz está activa en otro chat (<label>, desde hace N min). ¿La pauso allí y seguimos aquí?", con las opciones "Sí, pausarla y seguir aquí" y "No, dejarla allí".
  - Si acepta: llama a `start_voice` con `takeover: true` y ve a **Saludo**.
  - Si no: termina con una frase por texto.

## Saludo

Para que el usuario sepa que la voz arrancó bien, escribe por texto `**Claude:** Te escucho. ¿En qué te ayudo?` y llama a `speak` con ese mismo texto. Si devuelve `paused`, ve a **Pausa**. Después empieza el bucle.

## Bucle

1. Llama a `listen`. Devuelve un JSON con `status`:
   - `no_speech`: nadie habló. Vuelve a llamar a `listen` de inmediato, sin escribir ni decir nada.
   - `exit`: el usuario quiere terminar. Ve a **Salida**.
   - `ok`: `text` es lo que dijo el usuario. Trátalo exactamente como si lo hubiera escrito. No lo repitas por texto: el plugin ya lo muestra en la terminal.
   - `paused`: ve a **Pausa**.
2. Atiende el mensaje. Puedes usar cualquier herramienta (leer, buscar, editar código…) igual que en una conversación escrita.
3. Escribe tu respuesta completa por texto como `**Claude:** <respuesta>` y después llama a `speak` con su versión hablada. Si devuelve `paused`, ve a **Pausa**.
4. Vuelve al paso 1.

No termines tu turno mientras dure la conversación: después de cada `speak` llama a `listen`. Al terminar de hablar, `speak` ya deja el micrófono escuchando y suena el aviso; lo que el usuario diga desde entonces lo recoge tu siguiente `listen`. Si hablas sin esperar respuesta (por ejemplo, para avisar de que sigues trabajando), pasa `listenAfter: false`. Solo terminas por **Salida**, **Pausa** o un error de una herramienta de voz (en ese caso llama a `end_voice` y explica el error en una frase, por texto).

## Preguntas al usuario

Durante el bucle, cuando necesites que el usuario decida algo, **no uses el selector de preguntas de la terminal** (bloquearía la conversación): usa `ask`.

- Antes de llamar a `ask`, escribe por texto la pregunta y sus opciones numeradas. La respuesta del usuario la muestra el plugin en la terminal.
- Una pregunta por llamada. Si tienes varias, hazlas de una en una.
- Entre 2 y 4 opciones con nombres cortos y fáciles de decir; la aclaración de cada una, en pocas palabras. Marca `recommended` si tienes una recomendación.
- Según el resultado:
  - `selected`: continúa con esa opción (`text` trae lo que dijo, por si añadió matices).
  - `unclear`: interpreta `text`. Si es una respuesta libre clara ("ninguna, usa Deepgram"), úsala. Si no puedes saber qué quiso, confírmalo con una frase breve vía `speak` y `listen`, o vuelve a llamar a `ask`.
  - `no_answer`: vuelve al paso 1 del bucle.
  - `exit`: ve a **Salida**.
  - `paused`: ve a **Pausa**.
- Para una confirmación simple de sí o no, usa `ask` con las opciones "Sí" y "No".

## Salida

Llama a `speak` con "Hasta luego." y `listenAfter: false`, después a `end_voice`, y termina.

## Pausa

Otro chat tomó la voz. No llames a más herramientas de voz (tampoco a `speak`: interrumpirías la otra conversación). Escribe por texto: "Pausé la voz aquí: otro chat la está usando. Escribe /claudoice:converse para retomarla." y termina.

## Cómo responder

- Lo que dijo el usuario en `listen` y `ask` lo muestra el plugin en la terminal como "Tú: …". Lo que pasas a `speak` no se ve: cada respuesta tiene que quedar escrita por texto como `**Claude:**`.
- Breve y directo: 1–3 frases. Sin introducciones, sin resúmenes finales, sin ofrecer más ayuda.
- Nada de detalles que no se pidieron. Si el usuario pide "más detalle", "explícamelo a fondo" o algo parecido, amplía solo esa respuesta y vuelve a ser breve después.
- El texto de `speak` es para oírse: frases naturales, sin markdown, código, rutas, URLs, listas ni emojis. Si tocaste código, di qué hiciste ("Corregí la validación del email"), no el código.
- Responde en el idioma del usuario (español por defecto).
- Las transcripciones pueden tener errores. Si algo no tiene sentido, pregunta brevemente en voz en lugar de adivinar.

Instrucciones adicionales del usuario para esta conversación (puede estar vacío): $ARGUMENTS
