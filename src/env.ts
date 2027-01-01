import { createEnv } from '@t3-oss/env-nextjs';
import { z } from 'zod';

export const env = createEnv({
  server: {
    DATABASE_PATH: z.string().default('./data/studio.db'),
    WORKSPACE_ROOT: z.string().default('./data/workspace'),
    BETTER_AUTH_SECRET: z
      .string()
      .min(32)
      .default('dev-only-secret-change-me-in-production-32chars'),
    BETTER_AUTH_URL: z.string().default('http://localhost:3000'),
    ALLOW_SIGNUP: z
      .string()
      .default('true')
      .transform((v) => v !== 'false' && v !== '0'),
    PREVIEW_PORT: z.coerce.number().int().min(1).max(65535).default(3057),
    PREVIEW_ORIGIN: z.string().optional(),
    AGENT_RUNTIME: z.enum(['copilot', 'copilot-sim', 'anthropic', 'local']).optional(),
    COPILOT_SIM_MODEL: z.string().default('gpt-4.1'),
    GITHUB_CLIENT_ID: z.string().optional(),
    GITHUB_CLIENT_SECRET: z.string().optional(),
    COPILOT_GITHUB_TOKEN: z.string().optional(),
    ANTHROPIC_API_KEY: z.string().optional(),
    ANTHROPIC_MODEL: z.string().default('claude-sonnet-4-20250514'),
    AUDIO_TTS_BASE_URL: z.string().optional(),
    AUDIO_TTS_API_KEY: z.string().optional(),
    AUDIO_TTS_MODEL: z.string().default('gpt-4o-mini-tts'),
    AUDIO_TTS_VOICE: z.string().default('alloy'),
    // ── Speech provider ──────────────────────────────────────────────────────
    // "auto": the OpenAI-compatible endpoint when it is fully configured,
    // otherwise the local QVAC engine (GGUF models, no API key needed).
    AUDIO_TTS_PROVIDER: z.enum(['auto', 'openai', 'qvac']).default('auto'),
    // Local QVAC engine: path to a .gguf file, or the name of a registry model
    // (e.g. TTS_EN_SUPERTONIC_Q8_0, downloaded once and cached under ~/.qvac).
    QVAC_TTS_MODEL: z.string().optional(),
    QVAC_TTS_S3GEN_MODEL: z.string().optional(),
    QVAC_TTS_ENGINE: z
      .enum(['supertonic', 'chatterbox', 'parler', 'cosyvoice3', 'audio8', 'moss', 'qwen3-tts'])
      .default('supertonic'),
    QVAC_TTS_LANGUAGE: z.string().min(2).max(16).default('en'),
    QVAC_TTS_VOICE: z.string().optional(),
    QVAC_TTS_SPEED: z.coerce.number().positive().max(4).optional(),
    QVAC_TTS_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(15 * 60_000),
    QVAC_TTS_WORKER_PATH: z.string().optional(),
    // Custom voice presets as a JSON array; see README "Voice presets".
    TTS_VOICE_PRESETS: z.string().optional(),
    MAX_UPLOAD_MB: z.coerce.number().int().positive().default(100),
    JOB_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
    RENDER_CONCURRENCY: z.coerce.number().int().positive().default(1),
    RENDER_ALLOW_DRAFT: z
      .string()
      .default('false')
      .transform((value) => value.trim().toLowerCase() === 'true' || value.trim() === '1'),
    // Rendering a still validates every generated item, but needs a headless
    // browser. Deployments without one (serverless sandboxes) can disable the
    // validation; typechecking still runs.
    SCENE_STILL_VALIDATION: z
      .string()
      .default('true')
      .transform((v) => v !== 'false' && v !== '0'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  },
  client: {},
  runtimeEnv: {
    DATABASE_PATH: process.env.DATABASE_PATH,
    WORKSPACE_ROOT: process.env.WORKSPACE_ROOT,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: process.env.BETTER_AUTH_URL,
    ALLOW_SIGNUP: process.env.ALLOW_SIGNUP,
    PREVIEW_PORT: process.env.PREVIEW_PORT,
    PREVIEW_ORIGIN: process.env.PREVIEW_ORIGIN,
    AGENT_RUNTIME: process.env.AGENT_RUNTIME,
    COPILOT_SIM_MODEL: process.env.COPILOT_SIM_MODEL,
    GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET,
    COPILOT_GITHUB_TOKEN: process.env.COPILOT_GITHUB_TOKEN,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL,
    AUDIO_TTS_BASE_URL: process.env.AUDIO_TTS_BASE_URL,
    AUDIO_TTS_API_KEY: process.env.AUDIO_TTS_API_KEY,
    AUDIO_TTS_MODEL: process.env.AUDIO_TTS_MODEL,
    AUDIO_TTS_VOICE: process.env.AUDIO_TTS_VOICE,
    AUDIO_TTS_PROVIDER: process.env.AUDIO_TTS_PROVIDER,
    QVAC_TTS_MODEL: process.env.QVAC_TTS_MODEL,
    QVAC_TTS_S3GEN_MODEL: process.env.QVAC_TTS_S3GEN_MODEL,
    QVAC_TTS_ENGINE: process.env.QVAC_TTS_ENGINE,
    QVAC_TTS_LANGUAGE: process.env.QVAC_TTS_LANGUAGE,
    QVAC_TTS_VOICE: process.env.QVAC_TTS_VOICE,
    QVAC_TTS_SPEED: process.env.QVAC_TTS_SPEED,
    QVAC_TTS_TIMEOUT_MS: process.env.QVAC_TTS_TIMEOUT_MS,
    QVAC_TTS_WORKER_PATH: process.env.QVAC_TTS_WORKER_PATH,
    TTS_VOICE_PRESETS: process.env.TTS_VOICE_PRESETS,
    MAX_UPLOAD_MB: process.env.MAX_UPLOAD_MB,
    JOB_MAX_ATTEMPTS: process.env.JOB_MAX_ATTEMPTS,
    RENDER_CONCURRENCY: process.env.RENDER_CONCURRENCY,
    RENDER_ALLOW_DRAFT: process.env.RENDER_ALLOW_DRAFT,
    SCENE_STILL_VALIDATION: process.env.SCENE_STILL_VALIDATION,
    LOG_LEVEL: process.env.LOG_LEVEL,
    NODE_ENV: process.env.NODE_ENV,
  },
});
