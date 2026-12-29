import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Better Auth tables (`user`, `session`, `account`, `verification`).
 * Field names and types must match what Better Auth expects — do not edit.
 * The password hash lives in `account`, not `user`.
 * ─────────────────────────────────────────────────────────────────────────────
 */

export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
});

export const session = sqliteTable('session', {
  id: text('id').primaryKey(),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
  token: text('token').notNull().unique(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
});

export const account = sqliteTable('account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: integer('access_token_expires_at', { mode: 'timestamp_ms' }),
  refreshTokenExpiresAt: integer('refresh_token_expires_at', { mode: 'timestamp_ms' }),
  scope: text('scope'),
  password: text('password'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
});

export const verification = sqliteTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
});

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * Studio tables.
 *
 * The database owns the timeline: `track` holds many `track_item` rows, each of
 * which carries its own prompt (audio_file / picked sceneId belong on the
 * item, not the track). Items on one track never overlap.
 * ─────────────────────────────────────────────────────────────────────────────
 */

const id = () =>
  text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());
const createdAt = () =>
  integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date());
const updatedAt = () =>
  integer('updated_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdate(() => new Date());
const projectRef = () =>
  text('project_id')
    .notNull()
    .references(() => project.id, { onDelete: 'cascade' });

export const project = sqliteTable(
  'project',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    /** The project-level prompt: one agent generates every scene from it. */
    prompt: text('prompt'),
    projectAbsPath: text('project_abs_path').notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('project_user_idx').on(t.userId)],
);

export const scene = sqliteTable(
  'scene',
  {
    id: id(),
    projectId: projectRef(),
    title: text('title').notNull(),
    description: text('description'),
    slug: text('slug').notNull(), // folder name under scenes/
    position: integer('position').notNull(),
    fps: integer('fps').notNull().default(30),
    width: integer('width').notNull().default(1920),
    height: integer('height').notNull().default(1080),
    durationInFrames: integer('duration_in_frames').notNull().default(300),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('scene_project_idx').on(t.projectId, t.position)],
);

export const asset = sqliteTable(
  'asset',
  {
    id: id(),
    projectId: projectRef(),
    kind: text('kind', { enum: ['audio', 'image', 'video', 'font'] }).notNull(),
    origin: text('origin', { enum: ['upload', 'generated'] }).notNull(),
    relativePath: text('relative_path').notNull(),
    mimeType: text('mime_type').notNull(),
    durationMs: integer('duration_ms'),
    /** Decoded audio peaks (0..1, ~25 per second) for waveform display. */
    waveform: text('waveform', { mode: 'json' }).$type<number[] | null>(),
    createdAt: createdAt(),
  },
  (t) => [index('asset_project_idx').on(t.projectId)],
);

export const track = sqliteTable(
  'track',
  {
    id: id(),
    sceneId: text('scene_id')
      .notNull()
      .references(() => scene.id, { onDelete: 'cascade' }),
    type: text('type', { enum: ['audio', 'video'] }).notNull(),
    title: text('title').notNull(), // auto 'Video 1', renamable
    position: integer('position').notNull(), // layer order
    muted: integer('muted', { mode: 'boolean' }).notNull().default(false),
    /** Kdenlive-style mixer: track gain in percent (100 = unchanged). */
    volume: integer('volume').notNull().default(100),
    /** Solo isolates this track's audio when any track is soloed. */
    solo: integer('solo', { mode: 'boolean' }).notNull().default(false),
    /** Kdenlive-style lock: blocks every edit to the track and its clips. */
    locked: integer('locked', { mode: 'boolean' }).notNull().default(false),
    /** Built-in Remotion transition id applied between consecutive items. */
    transition: text('transition'),
    createdAt: createdAt(),
  },
  (t) => [index('track_scene_idx').on(t.sceneId, t.position)],
);

export const trackItem = sqliteTable(
  'track_item',
  {
    id: id(),
    trackId: text('track_id')
      .notNull()
      .references(() => track.id, { onDelete: 'cascade' }),
    source: text('source', { enum: ['prompt', 'asset', 'scene'] }).notNull(),
    prompt: text('prompt'),
    assetId: text('asset_id').references(() => asset.id, { onDelete: 'restrict' }),
    refSceneId: text('ref_scene_id').references((): AnySQLiteColumn => scene.id, {
      onDelete: 'restrict',
    }),
    startFrame: integer('start_frame').notNull(),
    durationInFrames: integer('duration_in_frames').notNull(),
    trimStartFrame: integer('trim_start_frame').notNull().default(0),
    volume: integer('volume').notNull().default(100),
    /** JSON array of built-in effect ids from the effects catalog. */
    effects: text('effects', { mode: 'json' }).$type<string[]>().notNull().default([]),
    status: text('status', {
      enum: ['draft', 'generating', 'ready', 'stale', 'failed'],
    })
      .notNull()
      .default('draft'),
    updatedAt: updatedAt(),
  },
  (t) => [index('track_item_track_idx').on(t.trackId, t.startFrame)],
);

/** Assets referenced by a prompt through `@[name](asset:<id>)` mentions. */
export const trackItemAsset = sqliteTable(
  'track_item_asset',
  {
    trackItemId: text('track_item_id')
      .notNull()
      .references(() => trackItem.id, { onDelete: 'cascade' }),
    assetId: text('asset_id')
      .notNull()
      .references(() => asset.id, { onDelete: 'restrict' }),
  },
  (t) => [primaryKey({ columns: [t.trackItemId, t.assetId] })],
);

/**
 * Per-user GitHub Copilot connection: the token is stored AES-256-GCM
 * encrypted (never returned to the client), plus the model selected from
 * the subscription's live model list.
 */
export const copilotConnection = sqliteTable('copilot_connection', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  /** AES-256-GCM encrypted GitHub PAT. */
  tokenEncrypted: text('token_encrypted').notNull(),
  /** GitHub login of the token owner, shown in the UI. */
  login: text('login').notNull(),
  /** Model id from the subscription's model list, used for generation. */
  modelId: text('model_id'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const job = sqliteTable(
  'job',
  {
    id: id(),
    projectId: projectRef(),
    kind: text('kind', {
      enum: ['agent', 'audio', 'autopilot', 'preview', 'render', 'still'],
    }).notNull(),
    status: text('status', {
      enum: ['queued', 'running', 'succeeded', 'failed', 'cancelled'],
    })
      .notNull()
      .default('queued'),
    payload: text('payload', { mode: 'json' }).notNull(),
    error: text('error'),
    /** Times the job has been claimed by the worker; caps retries (poison pill). */
    attempts: integer('attempts').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('job_project_idx').on(t.projectId, t.createdAt)],
);

export const jobEvent = sqliteTable(
  'job_event',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    jobId: text('job_id')
      .notNull()
      .references(() => job.id, { onDelete: 'cascade' }),
    data: text('data', { mode: 'json' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('job_event_job_idx').on(t.jobId, t.seq)],
);

// ── Inferred types ────────────────────────────────────────────────────────────

export type User = typeof user.$inferSelect;
export type Project = typeof project.$inferSelect;
export type Scene = typeof scene.$inferSelect;
export type Asset = typeof asset.$inferSelect;
export type Track = typeof track.$inferSelect;
export type TrackItem = typeof trackItem.$inferSelect;
export type CopilotConnection = typeof copilotConnection.$inferSelect;
export type ProviderConfig = typeof providerConfig.$inferSelect;
export type McpToken = typeof mcpToken.$inferSelect;
export type Job = typeof job.$inferSelect;
export type JobEvent = typeof jobEvent.$inferSelect;

export type TrackItemStatus = TrackItem['status'];
export type AssetKind = Asset['kind'];
export type JobKind = Job['kind'];
export type JobStatus = Job['status'];
export type ItemSource = TrackItem['source'];

/**
 * Per-user custom AI provider (credential-login users bring their own key:
 * anthropic, openai, deepseek or gemini). GitHub-login users use Copilot
 * instead and never touch this table.
 */
export const providerConfig = sqliteTable('provider_config', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  provider: text('provider', {
    enum: ['anthropic', 'openai', 'deepseek', 'gemini'],
  }).notNull(),
  apiKeyEncrypted: text('api_key_encrypted').notNull(),
  model: text('model'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Per-user token for the built-in MCP server (Authorization: Bearer ...). */
export const mcpToken = sqliteTable('mcp_token', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  createdAt: createdAt(),
});
