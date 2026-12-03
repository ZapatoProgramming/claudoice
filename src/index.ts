/**
 * API pública de Claudoice. Permite montar el servidor con adaptadores propios sin hacer fork:
 *
 *   const server = createVoiceServer({
 *     listen: createListen({ source: ffmpegMic(), stt: miStt }),
 *     speak: createSpeak({ tts: miTts, player: afplayPlayer() }),
 *   });
 */

// Núcleo: puertos, tipos y casos de uso
export { PCM_CHANNELS, PCM_SAMPLE_RATE, type AudioClip } from './core/audio.js';
export type {
  AcquireResult,
  AudioPlayer,
  AudioSource,
  CallOptions,
  Cue,
  LockOwner,
  SessionLock,
  SpeechToText,
  TextToSpeech,
  TranscribeOptions,
  TypedInput,
  VoiceResource,
} from './core/ports.js';
export { VoiceError, abortedError, asVoiceError, throwIfAborted, type VoiceErrorCode } from './core/errors.js';
export {
  DEFAULT_ENDPOINTER_OPTIONS,
  createEndpointer,
  frameLevelDb,
  type EndpointResult,
  type Endpointer,
  type EndpointerOptions,
} from './core/endpointer.js';
export {
  DEFAULT_EXIT_PHRASES,
  DEFAULT_FILLER_WORDS,
  DEFAULT_HALLUCINATIONS,
  createTranscriptPolicy,
  type TranscriptPolicy,
  type TranscriptPolicyOptions,
  type TranscriptVerdict,
} from './core/transcript-policy.js';
export { encodeWav } from './core/wav.js';
export {
  DEFAULT_CUE_DURATION_MS,
  MAX_CUE_WAIT_MS,
  createCueGate,
  locateCue,
  noiseFloorDb,
  type CueGate,
  type CueGateOptions,
  type CueLocation,
} from './core/cue-gate.js';
export {
  DEFAULT_LISTEN_SECONDS,
  createListen,
  type Listen,
  type ListenOptions,
  type ListenRequest,
  type ListenResult,
} from './core/listen.js';
export { DEFAULT_SETTLE_MS, createSpeak, type Speak, type SpeakOptions, type SpeakRequest } from './core/speak.js';
export {
  NO_MICROPHONE_MESSAGE,
  createNativeConversation,
  type NativeConversation,
  type NativeConversationOptions,
  type NativeInputState,
  type NativeVoice,
} from './core/native-conversation.js';
export {
  MAX_CHOICE_OPTIONS,
  MIN_CHOICE_OPTIONS,
  formatChoicePrompt,
  type ChoiceOption,
  type ChoiceQuestion,
} from './core/choice-prompt.js';
export { matchChoice, type ChoiceMatch } from './core/choice-matcher.js';
export {
  DEFAULT_MAX_REPEATS,
  DEFAULT_SILENT_RETRIES,
  createAsk,
  type Ask,
  type AskOptions,
  type AskRequest,
  type AskResult,
} from './core/ask.js';
export { createMemoryLockHub, type MemoryLockHub } from './core/memory-lock.js';
export {
  ASK_MIC_DEVICE,
  createMicrophoneSelection,
  type MicrophoneChoice,
  type MicrophoneMemory,
  type MicrophoneSelection,
  type MicrophoneSelectionOptions,
  type MicrophoneSelector,
  type SelectMicrophoneResult,
} from './core/microphone.js';
export {
  DEFAULT_IDLE_CHECK_MS,
  DEFAULT_LOCK_CHECK_MS,
  createVoiceSession,
  type ChooseMicrophone,
  type DisposableVoiceSession,
  type OwnerInfo,
  type InputMode,
  type InputPaused,
  type Paused,
  type Spoken,
  type StartResult,
  type Typed,
  type VoiceSession,
  type VoiceSessionOptions,
} from './core/voice-session.js';
export { createReloadableSession, type ReloadableSessionOptions } from './core/reloadable-session.js';

// Registro de proveedores
export {
  createRegistry,
  defineProvider,
  readEnv,
  unavailablePort,
  type Env,
  type PortsByKind,
  type ProviderDefinition,
  type ProviderKind,
  type ProviderRegistry,
} from './adapters/registry.js';
export { builtinProviders } from './adapters/builtin.js';

// Adaptadores incluidos
export {
  DEFAULT_WHISPER_MODEL,
  DEFAULT_WHISPER_VAD_MODEL,
  WHISPER_INFERENCE_TIMEOUT_MS,
  WHISPER_STARTUP_TIMEOUT_MS,
  launchWhisperServer,
  whisperCpp,
  whisperCppStt,
  type LaunchWhisperServer,
  type LaunchWhisperServerDeps,
  type WhisperCppConfig,
  type WhisperServer,
} from './adapters/stt/whisper-cpp.js';
export {
  elevenLabs,
  elevenLabsTts,
  type ElevenLabsConfig,
  type ElevenLabsSpeechClient,
} from './adapters/tts/elevenlabs.js';
export { macosSay, macosSayTts, type MacosSayConfig } from './adapters/tts/macos-say.js';
export {
  DEFAULT_KOKORO_PYTHON,
  KOKORO_SERVER_SCRIPT,
  KOKORO_STARTUP_TIMEOUT_MS,
  KOKORO_SYNTHESIS_TIMEOUT_MS,
  kokoro,
  kokoroTts,
  launchKokoroServer,
  type KokoroConfig,
  type KokoroDeps,
  type LaunchKokoroServer,
} from './adapters/tts/kokoro.js';
export {
  DEFAULT_F5TTS_CHECKPOINT,
  DEFAULT_F5TTS_PYTHON,
  DEFAULT_F5TTS_REF_AUDIO,
  DEFAULT_F5TTS_REF_TEXT,
  DEFAULT_F5TTS_VOCAB,
  F5TTS_SERVER_SCRIPT,
  F5TTS_STARTUP_TIMEOUT_MS,
  F5TTS_SYNTHESIS_TIMEOUT_MS,
  f5tts,
  f5ttsTts,
  launchF5ttsServer,
  type F5ttsConfig,
  type F5ttsDeps,
  type LaunchF5ttsServer,
} from './adapters/tts/f5tts.js';
export {
  DEFAULT_QWEN3TTS_MODEL,
  DEFAULT_QWEN3TTS_PYTHON,
  DEFAULT_QWEN3TTS_REF_AUDIO,
  DEFAULT_QWEN3TTS_REF_TEXT,
  QWEN3TTS_SERVER_SCRIPT,
  QWEN3TTS_STARTUP_TIMEOUT_MS,
  QWEN3TTS_SYNTHESIS_TIMEOUT_MS,
  launchQwen3ttsServer,
  qwen3tts,
  qwen3ttsTts,
  type LaunchQwen3ttsServer,
  type Qwen3ttsConfig,
  type Qwen3ttsDeps,
} from './adapters/tts/qwen3tts.js';
export {
  DEFAULT_MIC_DEVICE,
  DEFAULT_MIC_STALL_MS,
  avfoundationAudioDevice,
  describeMicInput,
  ffmpegMic,
  listAvfoundationInputs,
  type AvfoundationInput,
  type FfmpegMicConfig,
} from './adapters/audio/ffmpeg-mic.js';
export { MACOS_TINK, afplayCue, afplayPlayer, type AfplayConfig } from './adapters/audio/afplay-player.js';
export { DEFAULT_MICROPHONE_MEMORY_PATH, fileMicrophoneMemory } from './adapters/audio/microphone-memory.js';
export {
  DEFAULT_LOCK_PATH,
  fileSessionLock,
  type FileLockConfig,
  type FileSessionLock,
} from './adapters/lock/file-lock.js';

// Utilidades para escribir adaptadores
export {
  DEFAULT_CHILDREN_DIR,
  fileChildRegistry,
  type ChildRecord,
  type ChildRegistry,
  type ChildRegistryDeps,
} from './adapters/shared/child-registry.js';
export {
  ProcessFailedError,
  processIsAlive,
  runProcess,
  type RunOptions,
  type RunProcess,
  type RunResult,
} from './adapters/shared/process.js';
export { extensionForMimeType, withTempFile } from './adapters/shared/temp-file.js';
export {
  LOCAL_HOST,
  launchLocalServer,
  untilAborted,
  type LaunchLocalServerDeps,
  type LocalServer,
  type LocalServerSpec,
} from './adapters/shared/local-server.js';
export {
  replyErrorDetail,
  replyJson,
  residentServer,
  type ResidentServer,
  type ResidentServerOptions,
  type ServerReply,
  type ServerRequest,
} from './adapters/shared/resident-server.js';
export {
  launchPythonTtsServer,
  localServerTts,
  requireVoiceReference,
  type LocalServerTtsOptions,
  type PythonTtsServerSpec,
  type VoiceReference,
} from './adapters/shared/local-tts.js';
export {
  CLEANUP_FILTER,
  DEFAULT_CLEAN_VOICES_DIR,
  DENOISE_MODEL,
  cleanVoiceReference,
  type CleanVoiceReferenceDeps,
} from './adapters/shared/voice-cleanup.js';
export {
  DATA_LAYOUT,
  PACKAGE_ROOT,
  PACKAGE_VERSION,
  PROJECT_PYTHON,
  fileExists,
  findPackageRoot,
  readPackageVersion,
  resolveDataLayout,
  scriptPath,
  setupHint,
  venvInstallHint,
  type DataLayout,
} from './adapters/shared/paths.js';

// Integraciones de agentes y flujo compartido
export {
  builtinAgents,
  claudeCodeAgent,
  genericAgent,
  opencodeAgent,
  resolveAgentProfile,
  type AgentProfile,
} from './agents/profile.js';
export { resolveAgentContext, type AgentContext } from './agents/context.js';
export { createConversationPrompt, createServerInstructions, VOICE_TOOL_NAMES } from './conversation/prompt.js';

// Servidor MCP
export {
  SERVER_INSTRUCTIONS,
  createVoiceMcpServer,
  createVoiceServer,
  type VoiceMcpServerOptions,
  type VoiceServerOptions,
} from './mcp/server.js';
