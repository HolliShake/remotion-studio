import { InvalidOperationError } from '@/shared/errors';
import type { AudioGeneratorInfo } from '../application/ports';

export type SpeechProvider = AudioGeneratorInfo['provider'];
export type VoiceGender = 'female' | 'male';

/** What a preset sets on a provider when it speaks. */
export type VoicePresetTarget = {
  voice: string;
  speed?: number | undefined;
  language?: string | undefined;
  /** QVAC only: the engine (and model) the voice lives in. */
  engine?: string | undefined;
  model?: string | undefined;
};

export type VoicePreset = {
  id: string;
  label: string;
  /** BCP-47-ish language tag the voice speaks, e.g. `en` or `fil`. */
  language: string;
  gender: VoiceGender;
  /** Settings per provider; a provider missing here cannot speak this preset. */
  targets: Partial<Record<SpeechProvider, VoicePresetTarget>>;
  /** Why the preset has no target, shown instead of a failed synthesis. */
  unavailableReason?: string;
  custom?: boolean;
};

export type VoicePresetView = VoicePreset & {
  /** True when the active provider has a target for this preset. */
  available: boolean;
};

/** Voice ids baked into the Supertonic GGUF (the default local model). */
export const SUPERTONIC_FEMALE_VOICES = ['F1', 'F2', 'F3', 'F4', 'F5'] as const;
export const SUPERTONIC_MALE_VOICES = ['M1', 'M2', 'M3', 'M4', 'M5'] as const;
export const SUPERTONIC_VOICES: readonly string[] = [
  ...SUPERTONIC_FEMALE_VOICES,
  ...SUPERTONIC_MALE_VOICES,
];

const NO_FILIPINO_REASON =
  'No local GGUF speech engine speaks Filipino yet (Supertonic, Chatterbox, Qwen3-TTS, Parler, CosyVoice3, Audio8 and MOSS all lack Tagalog). Add a Filipino voice from an OpenAI-compatible provider with a custom preset (TTS_VOICE_PRESETS) to use it.';

/**
 * Built-in voice presets. A `voice` argument may name one of these instead of
 * a raw provider voice id.
 */
export const BUILTIN_VOICE_PRESETS: readonly VoicePreset[] = [
  {
    id: 'en-female',
    label: 'English · Female, natural',
    language: 'en',
    gender: 'female',
    targets: {
      qvac: { voice: 'F1', speed: 1, language: 'en', engine: 'supertonic' },
      openai: { voice: 'nova' },
    },
  },
  {
    id: 'en-male',
    label: 'English · Male, natural',
    language: 'en',
    gender: 'male',
    targets: {
      qvac: { voice: 'M1', speed: 1, language: 'en', engine: 'supertonic' },
      openai: { voice: 'onyx' },
    },
  },
  {
    id: 'fil-female',
    label: 'Filipino · Female, natural',
    language: 'fil',
    gender: 'female',
    targets: {},
    unavailableReason: NO_FILIPINO_REASON,
  },
  {
    id: 'fil-male',
    label: 'Filipino · Male, natural',
    language: 'fil',
    gender: 'male',
    targets: {},
    unavailableReason: NO_FILIPINO_REASON,
  },
];

/** Shape of one entry in the `TTS_VOICE_PRESETS` JSON array. */
export type CustomVoicePresetInput = {
  id: string;
  label?: string;
  language?: string;
  gender?: string;
  /** Which provider the voice belongs to; `any` applies to both. */
  provider: SpeechProvider | 'any';
  voice: string;
  speed?: number;
  engine?: string;
  model?: string;
};

const CUSTOM_ID = /^[a-z0-9][a-z0-9-]{1,40}$/;

/**
 * Parses custom presets from JSON (the `TTS_VOICE_PRESETS` variable). Invalid
 * entries are skipped so one typo cannot take the studio down.
 */
export const parseCustomVoicePresets = (json: string | undefined | null): VoicePreset[] => {
  if (!json || json.trim().length === 0) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const presets: VoicePreset[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const input = entry as Partial<CustomVoicePresetInput>;
    if (typeof input.id !== 'string' || !CUSTOM_ID.test(input.id)) continue;
    if (typeof input.voice !== 'string' || input.voice.length === 0) continue;
    const provider = input.provider ?? 'any';
    const target: VoicePresetTarget = {
      voice: input.voice,
      ...(typeof input.speed === 'number' && input.speed > 0 ? { speed: input.speed } : {}),
      ...(input.language ? { language: input.language } : {}),
      ...(input.engine ? { engine: input.engine } : {}),
      ...(input.model ? { model: input.model } : {}),
    };
    const gender =
      input.gender === 'male' ? 'male' : input.gender === 'female' ? 'female' : undefined;
    presets.push({
      id: input.id,
      label: input.label ?? input.id,
      language: input.language ?? 'custom',
      gender: gender ?? 'female',
      targets: provider === 'any' ? { qvac: target, openai: target } : { [provider]: target },
      custom: true,
    });
  }
  return presets;
};

/** Built-in presets plus the custom ones, custom entries overriding built-ins with the same id. */
export const allVoicePresets = (customJson?: string | null): VoicePreset[] => {
  const custom = parseCustomVoicePresets(customJson);
  const customIds = new Set(custom.map((preset) => preset.id));
  return [...custom, ...BUILTIN_VOICE_PRESETS.filter((preset) => !customIds.has(preset.id))];
};

/** The presets for the UI and MCP, with their availability on `provider`. */
export const listVoicePresets = (
  provider: SpeechProvider,
  customJson?: string | null,
): VoicePresetView[] =>
  allVoicePresets(customJson).map((preset) => ({
    ...preset,
    available: preset.targets[provider] !== undefined,
  }));

/**
 * Resolves a `voice` argument: a preset id becomes that preset's settings for
 * the provider; anything else is a raw voice id and is returned unchanged.
 * Throws for a preset the provider cannot speak, so the caller gets the reason
 * instead of a synthesis that would sound wrong.
 */
export const resolveVoice = (
  voice: string,
  provider: SpeechProvider,
  customJson?: string | null,
): VoicePresetTarget => {
  const preset = allVoicePresets(customJson).find((p) => p.id === voice);
  if (!preset) return { voice };
  const target = preset.targets[provider];
  if (!target) {
    throw new InvalidOperationError(
      preset.unavailableReason ?? `The ${provider} provider has no voice for "${preset.label}".`,
    );
  }
  return target;
};
