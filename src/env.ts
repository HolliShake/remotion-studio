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
    AUDIO_TTS_BASE_URL: z.string().optional(),
    AUDIO_TTS_API_KEY: z.string().optional(),
    AUDIO_TTS_MODEL: z.string().default('gpt-4o-mini-tts'),
    AUDIO_TTS_VOICE: z.string().default('alloy'),
    MAX_UPLOAD_MB: z.coerce.number().int().positive().default(100),
    // A job that fails (or crashes the worker) this many times is quarantined
    // as a poison pill instead of being retried, so the queue always drains.
    JOB_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
    // Browser tabs per render; unset lets Remotion pick from the CPU count.
    RENDER_CONCURRENCY: z.coerce.number().int().positive().optional(),
    // H.264 quality: lower is better (18 is visually lossless).
    RENDER_CRF: z.coerce.number().int().min(1).max(51).default(18),
    // Allow exports that still contain clips which are not `ready`.
    RENDER_ALLOW_DRAFT: z
      .string()
      .default('false')
      .transform((v) => v === 'true' || v === '1'),
    // Longest a single job (usually a render) may run before it is retried.
    JOB_TIMEOUT_SECS: z.coerce.number().int().positive().default(7200),
    // Local Chrome/headless shell, for hosts that cannot download one.
    REMOTION_BROWSER_EXECUTABLE: z.string().optional(),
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
    AUDIO_TTS_BASE_URL: process.env.AUDIO_TTS_BASE_URL,
    AUDIO_TTS_API_KEY: process.env.AUDIO_TTS_API_KEY,
    AUDIO_TTS_MODEL: process.env.AUDIO_TTS_MODEL,
    AUDIO_TTS_VOICE: process.env.AUDIO_TTS_VOICE,
    MAX_UPLOAD_MB: process.env.MAX_UPLOAD_MB,
    JOB_MAX_ATTEMPTS: process.env.JOB_MAX_ATTEMPTS,
    RENDER_CONCURRENCY: process.env.RENDER_CONCURRENCY,
    SCENE_STILL_VALIDATION: process.env.SCENE_STILL_VALIDATION,
    RENDER_CRF: process.env.RENDER_CRF,
    RENDER_ALLOW_DRAFT: process.env.RENDER_ALLOW_DRAFT,
    JOB_TIMEOUT_SECS: process.env.JOB_TIMEOUT_SECS,
    REMOTION_BROWSER_EXECUTABLE: process.env.REMOTION_BROWSER_EXECUTABLE,
    LOG_LEVEL: process.env.LOG_LEVEL,
    NODE_ENV: process.env.NODE_ENV,
  },
});
