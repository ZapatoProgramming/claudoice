// Empaqueta el servidor MCP y los hooks de Claude Code, con sus dependencias, en plugins/claude-code/server/,
// junto a los scripts de Python que lanzan los TTS locales. Así el plugin funciona instalado directamente desde
// el repositorio, sin npm install ni build. Se ejecuta en `npm run build`; commitea el resultado.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const plugin = join(root, 'plugins', 'claude-code');
const out = join(plugin, 'server');
const dist = join(root, 'dist');

const entries = {
  'claudoice.mjs': join(dist, 'main.js'),
  'pre-tool.mjs': join(dist, 'agents', 'claude-code', 'pre-tool-main.js'),
  'echo.mjs': join(dist, 'agents', 'claude-code', 'echo-main.js'),
  'narrate.mjs': join(dist, 'agents', 'claude-code', 'narrate-main.js'),
};
// Solo lo que el plugin ejecuta. Nunca src/voices_references: son voces de personas reales.
const assets = {
  // .mcp.json y los hooks lanzan Node con él: encuentra el de Homebrew aunque no esté en el PATH de Claude Code.
  'run-node.sh': join(root, 'scripts', 'run-node.sh'),
  'scripts/local_tts_server.py': join(root, 'scripts', 'local_tts_server.py'),
  'scripts/kokoro-server.py': join(root, 'scripts', 'kokoro-server.py'),
  'scripts/f5tts-server.py': join(root, 'scripts', 'f5tts-server.py'),
  'scripts/qwen3tts-server.py': join(root, 'scripts', 'qwen3tts-server.py'),
  // Modelo de RNNoise con el que se limpia el ruido de la voz de referencia antes de clonarla.
  'scripts/rnnoise-sh.rnnn': join(root, 'scripts', 'rnnoise-sh.rnnn'),
  'scripts/download-model.sh': join(root, 'scripts', 'download-model.sh'),
  'env.example': join(root, '.env.example'),
};

for (const source of Object.values(entries)) {
  if (!existsSync(source)) {
    console.error(`Falta ${source}: ejecuta npm run build desde la raíz del repositorio.`);
    process.exit(1);
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'scripts'), { recursive: true });

for (const [file, input] of Object.entries(entries)) {
  const bundle = await rolldown({ input, platform: 'node', logLevel: 'warn' });
  // Minificado: el SDK de ElevenLabs es casi todo el servidor y sin minificar duplica el peso que entra en git.
  await bundle.write({ file: join(out, file), format: 'esm', codeSplitting: false, sourcemap: false, minify: true });
  await bundle.close();
}
for (const [file, source] of Object.entries(assets)) copyFileSync(source, join(out, file));

// paths.ts busca hacia arriba el primer package.json: este fija la raíz del paquete en server/, junto a scripts/.
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
writeFileSync(
  join(out, 'package.json'),
  `${JSON.stringify(
    {
      name: 'claudoice-plugin-server',
      private: true,
      version,
      type: 'module',
      description: 'Generado por scripts/bundle-plugin.mjs. No lo edites.',
    },
    null,
    2,
  )}\n`,
);

// Claude Code decide si hay actualización por la versión del plugin: se mantiene igual que la del paquete.
const manifestPath = join(plugin, '.claude-plugin', 'plugin.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
if (manifest.version !== version) {
  manifest.version = version;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

const kb = (file) => Math.round(statSync(join(out, file)).size / 1024);
console.log(
  `plugin empaquetado en plugins/claude-code/server (${Object.keys(entries)
    .map((file) => `${file} ${kb(file)} KB`)
    .join(', ')})`,
);
