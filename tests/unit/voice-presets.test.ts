import { describe, expect, it } from 'vitest';
import {
  BUILTIN_VOICE_PRESETS,
  SUPERTONIC_VOICES,
  listVoicePresets,
  parseCustomVoicePresets,
  resolveVoice,
} from '@/modules/assets/domain/voice-presets';

describe('voice presets', () => {
  it('ships English natural male and female presets and two Filipino slots', () => {
    expect(BUILTIN_VOICE_PRESETS.map((p) => p.id)).toEqual([
      'en-female',
      'en-male',
      'fil-female',
      'fil-male',
    ]);
    expect(BUILTIN_VOICE_PRESETS.find((p) => p.id === 'en-female')?.gender).toBe('female');
    expect(BUILTIN_VOICE_PRESETS.find((p) => p.id === 'en-male')?.gender).toBe('male');
  });

  it('resolves the English presets to real Supertonic voices on the local engine', () => {
    const female = resolveVoice('en-female', 'qvac');
    const male = resolveVoice('en-male', 'qvac');
    expect(female).toMatchObject({ engine: 'supertonic', language: 'en', speed: 1 });
    expect(male).toMatchObject({ engine: 'supertonic', language: 'en', speed: 1 });
    expect(female.voice).toMatch(/^F\d$/);
    expect(male.voice).toMatch(/^M\d$/);
    for (const voice of SUPERTONIC_VOICES) expect(voice).toMatch(/^[FM]\d$/);
  });

  it('resolves the English presets on the OpenAI-compatible provider', () => {
    expect(resolveVoice('en-female', 'openai').voice).toBe('nova');
    expect(resolveVoice('en-male', 'openai').voice).toBe('onyx');
  });

  it('refuses the Filipino presets with the reason instead of speaking wrongly', () => {
    for (const id of ['fil-female', 'fil-male']) {
      for (const provider of ['qvac', 'openai'] as const) {
        expect(() => resolveVoice(id, provider)).toThrow(
          /No local GGUF speech engine speaks Filipino/,
        );
      }
    }
  });

  it('passes raw voice ids through unchanged', () => {
    expect(resolveVoice('F3', 'qvac')).toEqual({ voice: 'F3' });
    expect(resolveVoice('echo', 'openai')).toEqual({ voice: 'echo' });
  });

  it('marks availability per provider for the UI and MCP', () => {
    const local = listVoicePresets('qvac');
    expect(local.find((p) => p.id === 'en-male')?.available).toBe(true);
    expect(local.find((p) => p.id === 'fil-male')).toMatchObject({ available: false });
    expect(local.find((p) => p.id === 'fil-male')?.unavailableReason).toMatch(/Filipino/);
  });

  it('parses custom presets and overrides a built-in with the same id', () => {
    const custom = JSON.stringify([
      {
        id: 'fil-female',
        label: 'Filipino · Maria',
        language: 'fil',
        gender: 'female',
        provider: 'openai',
        voice: 'elevenlabs-filipino-voice-id',
      },
      { id: 'bad id with spaces', provider: 'any', voice: 'x' },
      { id: 'no-voice', provider: 'any' },
      'junk',
    ]);
    const presets = parseCustomVoicePresets(custom);
    expect(presets).toHaveLength(1);
    expect(presets[0]).toMatchObject({ id: 'fil-female', gender: 'female', custom: true });
    expect(presets[0]?.targets.openai?.voice).toBe('elevenlabs-filipino-voice-id');

    // The custom entry replaces the built-in Filipino female preset on that provider.
    expect(resolveVoice('fil-female', 'openai', custom).voice).toBe('elevenlabs-filipino-voice-id');
    expect(() => resolveVoice('fil-female', 'qvac', custom)).toThrow(/Filipino/);
    // The built-in Filipino male preset is untouched.
    expect(() => resolveVoice('fil-male', 'openai', custom)).toThrow(/Filipino/);
  });

  it('ignores malformed custom preset JSON', () => {
    expect(parseCustomVoicePresets('{not json')).toEqual([]);
    expect(parseCustomVoicePresets('{"id":"x"}')).toEqual([]);
    expect(parseCustomVoicePresets('')).toEqual([]);
    expect(parseCustomVoicePresets(undefined)).toEqual([]);
  });
});
