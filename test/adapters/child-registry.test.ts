import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fileChildRegistry } from '../../src/adapters/shared/child-registry.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'claudoice-children-'));
  dirs.push(dir);
  return dir;
}

const OWNER = 100;
const CHILD = 200;
const SIGNATURE = ['whisper-server', '--port 8123'];
const COMMAND = 'whisper-server -m /models/x.bin --host 127.0.0.1 --port 8123 --suppress-nst';

/** Procesos simulados: quién está vivo y con qué línea de comando. */
function processes(dir: string, alive: number[], commands: Record<number, string> = { [CHILD]: COMMAND }) {
  const running = new Set(alive);
  const kill = vi.fn((pid: number) => {
    running.delete(pid);
  });
  const registryFor = (ownerPid: number) =>
    fileChildRegistry(dir, {
      ownerPid,
      isAlive: (pid) => running.has(pid),
      commandOf: async (pid) => (running.has(pid) ? commands[pid] : undefined),
      kill,
    });
  return { registryFor, kill };
}

describe('fileChildRegistry', () => {
  it('mata el hijo de un dueño que ya no existe y borra su registro', async () => {
    const dir = await tempDir();
    const { registryFor, kill } = processes(dir, [OWNER, CHILD]);
    await registryFor(OWNER).register({ pid: CHILD, signature: SIGNATURE });

    const { registryFor: afterCrash, kill: killAfterCrash } = processes(dir, [CHILD]);
    await expect(afterCrash(300).reapOrphans()).resolves.toBe(1);

    expect(killAfterCrash).toHaveBeenCalledWith(CHILD);
    expect(kill).not.toHaveBeenCalled();
    await expect(readdir(dir)).resolves.toEqual([]);
  });

  it('no toca los hijos de un dueño vivo', async () => {
    const dir = await tempDir();
    const { registryFor, kill } = processes(dir, [OWNER, CHILD]);
    await registryFor(OWNER).register({ pid: CHILD, signature: SIGNATURE });

    await expect(registryFor(300).reapOrphans()).resolves.toBe(0);

    expect(kill).not.toHaveBeenCalled();
    await expect(readdir(dir)).resolves.toEqual([`${CHILD}.json`]);
  });

  it('no mata un proceso que heredó el PID, pero olvida el registro', async () => {
    const dir = await tempDir();
    await processes(dir, [OWNER, CHILD]).registryFor(OWNER).register({ pid: CHILD, signature: SIGNATURE });

    const { registryFor, kill } = processes(dir, [CHILD], { [CHILD]: 'node /otra/app.js' });
    await expect(registryFor(300).reapOrphans()).resolves.toBe(0);

    expect(kill).not.toHaveBeenCalled();
    await expect(readdir(dir)).resolves.toEqual([]);
  });

  it('desregistrar borra el registro', async () => {
    const dir = await tempDir();
    const unregister = await processes(dir, [OWNER, CHILD]).registryFor(OWNER).register({ pid: CHILD, signature: SIGNATURE });

    await unregister();

    await expect(readdir(dir)).resolves.toEqual([]);
  });

  it('descarta registros corruptos y tolera que el directorio no exista', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, '999.json'), '{no es json');
    const { registryFor, kill } = processes(dir, [999]);

    await expect(registryFor(300).reapOrphans()).resolves.toBe(0);
    expect(kill).not.toHaveBeenCalled();
    await expect(readdir(dir)).resolves.toEqual([]);

    await expect(processes(join(dir, 'no-existe'), []).registryFor(300).reapOrphans()).resolves.toBe(0);
  });
});
