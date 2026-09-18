import { basename } from 'node:path';
import { resolveAgentProfile, type AgentProfile } from './profile.js';

export interface AgentContext {
  readonly profile: AgentProfile;
  readonly projectDirectory: string;
  readonly label: string;
}

/** El contexto del host se resuelve en la entrada, nunca dentro del núcleo de voz. */
export function resolveAgentContext(env: Readonly<Record<string, string | undefined>>, cwd: string): AgentContext {
  const read = (key: string) => env[key]?.trim() || undefined;
  const profile = resolveAgentProfile(read('CLAUDOICE_AGENT') ?? 'generic');
  const projectDirectory =
    read('CLAUDOICE_PROJECT_DIR') ??
    (profile.projectDirectoryEnv ? read(profile.projectDirectoryEnv) : undefined) ??
    cwd;
  return {
    profile,
    projectDirectory,
    label: `${profile.displayName} · ${basename(projectDirectory) || projectDirectory}`,
  };
}
