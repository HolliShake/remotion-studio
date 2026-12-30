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
    GITHUB_CLIENT_ID: z.string().optional(),
    GITHUB_CLIENT_SECRET: z.string().optional(),
    COPILOT_GITHUB_TOKEN: z.string().optional(),
    /** Model of the simulated Copilot subscription when AGENT_RUNTIME=copilot-sim. */
    COPILOT_SIM_MODEL: z.string().optional(),
    ANTHROPIC_API_KEY: z.string().optional(),
    ANTHROPIC_MODEL: z.string().default('claude-sonnet-4-20250514'),
    AUDIO_TTS_PROVIDER: z.enum(['openai-compatible', 'qvac-ggml']).default('openai-compatible'),
    AUDIO_TTS_BASE_URL: z.string().optional(),
    AUDIO_TTS_API_KEY: z.string().optional(),
    AUDIO_TTS_MODEL: z.string().default('gpt-4o-mini-tts'),
    AUDIO_TTS_VOICE: z.string().default('alloy'),
    QVAC_TTS_MODEL_DIR: z.string().default('./data/tts-models/chatterbox'),
    QVAC_TTS_REFERENCE_AUDIO: z.string().optional(),
    QVAC_TTS_LANGUAGE: z.string().default('en'),
    QVAC_TTS_USE_GPU: z
      .string()
      .default('false')
      .transform((value) => value.trim().toLowerCase() === 'true' || value.trim() === '1'),
    MAX_UPLOAD_MB: z.coerce.number().int().positive().default(100),
    // A job that fails (or crashes the worker) this many times is quarantined
    // as a poison pill instead of being retried, so the queue always drains.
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
    GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET,
    COPILOT_GITHUB_TOKEN: process.env.COPILOT_GITHUB_TOKEN,
    COPILOT_SIM_MODEL: process.env.COPILOT_SIM_MODEL,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL,
    AUDIO_TTS_PROVIDER: process.env.AUDIO_TTS_PROVIDER,
    AUDIO_TTS_BASE_URL: process.env.AUDIO_TTS_BASE_URL,
    AUDIO_TTS_API_KEY: process.env.AUDIO_TTS_API_KEY,
    AUDIO_TTS_MODEL: process.env.AUDIO_TTS_MODEL,
    AUDIO_TTS_VOICE: process.env.AUDIO_TTS_VOICE,
    QVAC_TTS_MODEL_DIR: process.env.QVAC_TTS_MODEL_DIR,
    QVAC_TTS_REFERENCE_AUDIO: process.env.QVAC_TTS_REFERENCE_AUDIO,
    QVAC_TTS_LANGUAGE: process.env.QVAC_TTS_LANGUAGE,
    QVAC_TTS_USE_GPU: process.env.QVAC_TTS_USE_GPU,
    MAX_UPLOAD_MB: process.env.MAX_UPLOAD_MB,
    JOB_MAX_ATTEMPTS: process.env.JOB_MAX_ATTEMPTS,
    RENDER_CONCURRENCY: process.env.RENDER_CONCURRENCY,
    RENDER_ALLOW_DRAFT: process.env.RENDER_ALLOW_DRAFT,
    SCENE_STILL_VALIDATION: process.env.SCENE_STILL_VALIDATION,
    LOG_LEVEL: process.env.LOG_LEVEL,
    NODE_ENV: process.env.NODE_ENV,
  },
});
