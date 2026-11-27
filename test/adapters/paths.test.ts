import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findPackageRoot, readPackageVersion, resolveDataLayout, setupHint } from '../../src/adapters/shared/paths.js';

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

describe('readPackageVersion', () => {
  it('lee la versión del package.json de la raíz', () => {
    const read = (path: string) => {
      expect(path).toBe(join('/repo', 'package.json'));
      return JSON.stringify({ name: 'claudoice', version: '1.2.3' });
    };
    expect(readPackageVersion('/repo', read)).toBe('1.2.3');
  });

  it('sin package.json legible, o sin versión, no inventa ninguna', () => {
    expect(readPackageVersion('/repo', () => { throw new Error('ENOENT'); })).toBeUndefined();
    expect(readPackageVersion('/repo', () => '{"name":"claudoice"}')).toBeUndefined();
    expect(readPackageVersion('/repo', () => 'no es json')).toBeUndefined();
  });
});

describe('resolveDataLayout', () => {
  it('sin CLAUDOICE_DATA_DIR usa el layout del repo', () => {
    expect(resolveDataLayout({}, '/repo')).toEqual({
      plugin: false,
      root: '/repo',
      envFile: '/repo/.env',
      venv: '/repo/.venv',
      voicesDir: '/repo/src/voices_references',
    });
  });

  it('con CLAUDOICE_DATA_DIR guarda .env, .venv y voces en esa carpeta', () => {
    const data = '/Users/u/.claude/plugins/data/claudoice-claudoice';
    expect(resolveDataLayout({ CLAUDOICE_DATA_DIR: data }, '/cache/server')).toEqual({
      plugin: true,
      root: data,
      envFile: join(data, '.env'),
      venv: join(data, '.venv'),
      voicesDir: join(data, 'voices'),
    });
  });

  it('ignora una variable vacía o que el host no sustituyó', () => {
    expect(resolveDataLayout({ CLAUDOICE_DATA_DIR: '  ' }, '/repo').root).toBe('/repo');
    expect(resolveDataLayout({ CLAUDOICE_DATA_DIR: '${CLAUDE_PLUGIN_DATA}' }, '/repo').plugin).toBe(false);
  });
});

describe('setupHint', () => {
  const repoFix = 'Descárgalo con: npm run download-model';

  it('en el plugin remite a /claudoice:setup, porque no hay repo ni npm', () => {
    const plugin = resolveDataLayout({ CLAUDOICE_DATA_DIR: '/data' }, '/cache/server');
    expect(setupHint('descargarlo', repoFix, plugin)).toBe('Escribe /claudoice:setup para descargarlo');
  });

  it('desde el código da el comando del repo', () => {
    expect(setupHint('descargarlo', repoFix, resolveDataLayout({}, '/repo'))).toBe(repoFix);
  });
});
