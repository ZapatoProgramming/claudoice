#!/bin/sh
# Lanza con Node un script del plugin de Claude Code: el servidor MCP o un hook. Uso: sh run-node.sh <script.mjs> [args]
#
# Claude Code no necesita Node, y pudo arrancar antes de que /claudoice:setup instalara Homebrew o Node, o sin el PATH
# de la shell (un editor abierto desde el Dock). Por eso se busca también en las rutas de Homebrew, que quedan en el
# PATH de lo que lanza el servidor (ffmpeg, whisper-server), y en las de los gestores de versiones habituales.
# Sin un `node` válido, el error explica qué hacer.
MIN_MAJOR=22
PATH="${PATH:+$PATH:}/opt/homebrew/bin:/usr/local/bin"
export PATH

found=""
for candidate in "$(command -v node 2>/dev/null)" /opt/homebrew/bin/node /usr/local/bin/node \
  "$HOME/.volta/bin/node" "$HOME/.asdf/shims/node" "$HOME/.local/share/mise/shims/node" \
  "$HOME"/.nvm/versions/node/*/bin/node; do
  [ -n "$candidate" ] && [ -x "$candidate" ] || continue
  version=$("$candidate" --version 2>/dev/null) || continue
  major=${version#v}
  major=${major%%.*}
  if [ "$major" -ge "$MIN_MAJOR" ] 2>/dev/null; then
    exec "$candidate" "$@"
  fi
  found="$version"
done

if [ -n "$found" ]; then
  echo "[claudoice] Claudoice necesita Node.js $MIN_MAJOR o superior y solo encontré $found. Escribe /claudoice:setup en Claude Code para actualizarlo." >&2
else
  echo "[claudoice] Claudoice necesita Node.js $MIN_MAJOR o superior y no lo encontré. Escribe /claudoice:setup en Claude Code para instalarlo." >&2
fi
exit 1
