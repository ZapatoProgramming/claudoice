import { z } from 'zod';
import { VoiceError } from '../core/errors.js';
import type { SpeechToText, TextToSpeech } from '../core/ports.js';

export type Env = Readonly<Record<string, string | undefined>>;

export interface PortsByKind {
  stt: SpeechToText;
  tts: TextToSpeech;
}

export type ProviderKind = keyof PortsByKind;

/**
 * Descripción declarativa de un proveedor: cómo leer su configuración del entorno,
 * cómo validarla y cómo construir el puerto.
 */
export interface ProviderDefinition<K extends ProviderKind = ProviderKind, C = any> {
  readonly kind: K;
  readonly id: string;
  readonly description: string;
  readonly configSchema: z.ZodType<C>;
  readonly fromEnv: (env: Env) => unknown;
  readonly create: (config: C) => PortsByKind[K];
}

export function defineProvider<K extends ProviderKind, C>(
  definition: ProviderDefinition<K, C>,
): ProviderDefinition<K, C> {
  return definition;
}

/** Lee una variable de entorno tratando los valores vacíos como ausentes. */
export function readEnv(env: Env, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

export interface ProviderRegistry {
  list(kind: ProviderKind): readonly ProviderDefinition[];
  /** Construye el puerto o lanza VoiceError CONFIG_INVALID con un mensaje accionable. */
  resolve<K extends ProviderKind>(kind: K, id: string, env: Env): PortsByKind[K];
}

export function createRegistry(providers: readonly ProviderDefinition[]): ProviderRegistry {
  const byKey = new Map<string, ProviderDefinition>();
  for (const provider of providers) {
    const key = `${provider.kind}:${provider.id}`;
    if (byKey.has(key)) throw new Error(`Proveedor duplicado: ${key}`);
    byKey.set(key, provider);
  }

  const list = (kind: ProviderKind) => providers.filter((provider) => provider.kind === kind);

  return {
    list,
    resolve<K extends ProviderKind>(kind: K, id: string, env: Env): PortsByKind[K] {
      const provider = byKey.get(`${kind}:${id}`);
      if (!provider) {
        const available = list(kind).map((p) => p.id).join(', ') || 'ninguno';
        throw new VoiceError(
          'CONFIG_INVALID',
          `Proveedor ${kind.toUpperCase()} desconocido: "${id}". Disponibles: ${available}.`,
        );
      }

      const parsed = provider.configSchema.safeParse(provider.fromEnv(env));
      if (!parsed.success) {
        throw new VoiceError(
          'CONFIG_INVALID',
          `Configuración inválida de ${kind.toUpperCase()} "${id}":\n${z.prettifyError(parsed.error)}`,
        );
      }
      return provider.create(parsed.data) as PortsByKind[K];
    },
  };
}

/**
 * Puerto que falla al usarse. Permite que el servidor arranque aunque falte configuración
 * y que el error llegue al usuario como resultado de la tool, no como un servidor caído.
 */
export function unavailablePort<K extends ProviderKind>(kind: K, id: string, error: VoiceError): PortsByKind[K] {
  const fail = async (): Promise<never> => {
    throw error;
  };
  const port: SpeechToText | TextToSpeech =
    kind === 'stt' ? { id, transcribe: fail } : { id, synthesize: fail };
  return port as PortsByKind[K];
}
