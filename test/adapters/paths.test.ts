import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findPackageRoot, resolveDataLayout } from '../../src/adapters/shared/paths.js';

describe('findPackageRoot', () => {
  const withPackageJsonIn = (...dirs: string[]) => (path: string) => dirs.some((dir) => path === join(dir, 'package.json'));

  it('sube desde dist/ hasta la raíz del repo', () => {
    expect(findPackageRoot('/repo/dist/adapters/shared', withPackageJsonIn('/repo'))).toBe('/repo');
  });

  it('se queda en la carpeta del servidor empaquetado, que trae su propio package.json', () => {
    const server = '/cache/claudoice/claudoice/0.1.0/server';
    expect(findPackageRoot(server, withPackageJsonIn(server, '/cache'))).toBe(server);
  });

  it('sin ningún package.json devuelve la carpeta de partida', () => {
    expect(findPackageRoot('/a/b/c', () => false)).toBe('/a/b/c');
  });
});

describe('resolveDataLayout', () => {
  it('sin CLAUDOICE_DATA_DIR usa el layout del repo', () => {
    expect(resolveDataLayout({}, '/repo')).toEqual({
      root: '/repo',
      envFile: '/repo/.env',
      venv: '/repo/.venv',
      voicesDir: '/repo/src/voices_references',
    });
  });

  it('con CLAUDOICE_DATA_DIR guarda .env, .venv y voces en esa carpeta', () => {
    const data = '/Users/u/.claude/plugins/data/claudoice-claudoice';
    expect(resolveDataLayout({ CLAUDOICE_DATA_DIR: data }, '/cache/server')).toEqual({
      root: data,
      envFile: join(data, '.env'),
      venv: join(data, '.venv'),
      voicesDir: join(data, 'voices'),
    });
  });

  it('ignora una variable vacía o que el host no sustituyó', () => {
    expect(resolveDataLayout({ CLAUDOICE_DATA_DIR: '  ' }, '/repo').root).toBe('/repo');
    expect(resolveDataLayout({ CLAUDOICE_DATA_DIR: '${CLAUDE_PLUGIN_DATA}' }, '/repo').root).toBe('/repo');
  });
});
