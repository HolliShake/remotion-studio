/**
 * End-to-end smoke test of the studio's generation pipeline — no web server,
 * but everything else is real: the SQLite database, the liteque job queue,
 * the worker's job dispatcher (createRunJob), the local agent runtime, the
 * typechecker, the timeline compiler, the esbuild preview bundle and the
 * preview origin. A headless Chromium (when available) then plays the
 * preview exactly as the studio's iframe does.
 *
 * Run with: pnpm test (included) or npx vitest run tests/smoke
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Runner } from 'liteque';
import { createDatabase, type StudioDatabase } from '@/server/db/db';
import { job, user } from '@/server/db/schema';
import { type StudioContainer } from '@/server/container';
import { createTestContainer } from '../helpers/remotion-skills';
import { createRunJob } from '../../worker/runner';
import { createJobEventStore, type ProjectJobEventRow } from '@/server/jobs/events';
import {
  getLitequeQueue,
  resetLitequeQueueForTests,
  type LitequePayload,
} from '@/server/jobs/queue';
import { signPreviewToken } from '@/server/signed-url';
import { startPreviewServer } from '@/modules/render/infrastructure/preview-server';
import { buildActivityEntries, type OperationalEvent } from '@/modules/agent/ui/operations-panel';
import type { Actor } from '@/shared/types';
import { env } from '@/env';

const actor: Actor = { userId: 'user-smoke-1' };
const HEADLINE = 'Smoke test headline card';

let database: StudioDatabase;
let container: StudioContainer;

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
    probe.on('error', reject);
  });

/**
 * Drives the real liteque queue with the real worker dispatcher until no
 * job is pending — the same `Runner` the worker process uses.
 */
const drainQueue = async (maxRounds = 20): Promise<void> => {
  for (let round = 0; round < maxRounds; round += 1) {
    const runner = new Runner<LitequePayload>(
      getLitequeQueue(),
      {
        run: createRunJob(container),
        onError: async () => undefined,
      },
      { concurrency: 1, pollIntervalMs: 50, timeoutSecs: 600 },
    );
    await runner.runUntilEmpty();
    const stats = await getLitequeQueue().stats();
    if (stats.pending === 0 && stats.pending_retry === 0 && stats.running === 0) return;
  }
  throw new Error('The job queue did not drain.');
};

const projectEvents = async (projectId: string): Promise<OperationalEvent[]> => {
  const rows: ProjectJobEventRow[] = await createJobEventStore(database.db).readProjectAfter(
    projectId,
    0,
    1000,
  );
  return rows.map((row) => ({
    ...row.data,
    jobId: row.jobId,
    jobKind: row.kind,
    sceneId: typeof row.data.sceneId === 'string' ? row.data.sceneId : null,
    itemId: typeof row.data.itemId === 'string' ? row.data.itemId : null,
    occurredAt: row.createdAt.toISOString(),
  }));
};

beforeAll(async () => {
  process.env.SCENE_STILL_VALIDATION = process.env.SCENE_SMOKE_STILL ?? 'false';
  // Each run gets a fresh queue database beside the fresh app database.
  process.env.DATABASE_PATH = path.join(path.dirname(env.DATABASE_PATH), 'smoke.db');
  resetLitequeQueueForTests();
  database = createDatabase(process.env.DATABASE_PATH);
  container = createTestContainer(database.db);
  await database.db
    .insert(user)
    .values({
      id: actor.userId,
      name: 'Smoke User',
      email: 'smoke@example.com',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoNothing();
}, 60_000);

afterAll(async () => {
  database?.sqlite.close();
});

describe('studio smoke test: prompt → generate → preview', () => {
  let projectId = '';
  let sceneId = '';
  let itemId = '';
  let generateJobId = '';
  let previewOrigin = '';
  let previewToken = '';
  let bundle = '';

  it('creates a project, a scene and a prompt item', async () => {
    const project = await container.commands.createProject(actor, {
      name: 'Smoke Project',
      description: 'Created by the smoke test',
    });
    expect(project.isOk()).toBe(true);
    if (project.isOk()) projectId = project.value.id;

    const scene = await container.commands.createScene(actor, { projectId, title: 'Smoke Scene' });
    expect(scene.isOk()).toBe(true);
    if (scene.isOk()) sceneId = scene.value.id;

    const timeline = await container.queries.getSceneTimeline(actor, sceneId);
    const videoTrackId = timeline.tracks.find((track) => track.type === 'video')!.id;
    const item = await container.commands.createTrackItem(actor, {
      trackId: videoTrackId,
      source: 'prompt',
      prompt: HEADLINE,
      startFrame: 0,
      durationInFrames: 90,
    });
    expect(item.isOk()).toBe(true);
    if (item.isOk()) itemId = item.value.itemId;
  });

  it('generates the item through the real queue and worker', async () => {
    const queued = await container.commands.queueGenerateItem(actor, { itemId });
    expect(queued.isOk()).toBe(true);
    if (queued.isOk()) generateJobId = queued.value.jobId;
    await drainQueue();

    const job = await container.queries.getJob(actor, generateJobId);
    expect(job.status).toBe('succeeded');

    const timeline = await container.queries.getSceneTimeline(actor, sceneId);
    const generated = timeline.tracks.flatMap((track) => track.items).find((i) => i.id === itemId);
    expect(generated?.status).toBe('ready');
  });

  it('compiles the ready item into the timeline (no placeholder)', async () => {
    const code = await container.queries.getSceneFileContent(
      actor,
      sceneId,
      'timeline.generated.tsx',
    );
    expect(code).toContain(`./items/${itemId}`);
    expect(code).not.toContain('Ready');

    const entry = await container.queries.getSceneFileContent(
      actor,
      sceneId,
      `items/${itemId}/index.tsx`,
    );
    expect(entry).toContain('useCurrentFrame');
  });

  it('builds a preview bundle that contains the generated component', async () => {
    const project = await container.queries.getProject(actor, projectId);
    const bundlePath = path.join(project.projectAbsPath, '.preview', sceneId, 'bundle.js');
    bundle = await fs.readFile(bundlePath, 'utf8');
    expect(bundle).toContain('mountPreview');
    expect(bundle).toContain(HEADLINE);
  });

  it('serves the preview through the preview origin with a signed token', async () => {
    const project = await container.queries.getProject(actor, projectId);
    const port = await freePort();
    const server = await startPreviewServer(
      {
        resolveScene: async (id) => {
          const scene = await database.db.query.scene.findFirst({
            where: (s, { eq }) => eq(s.id, id),
          });
          return scene
            ? {
                projectId: scene.projectId,
                projectAbsPath: project.projectAbsPath,
                slug: scene.slug,
              }
            : undefined;
        },
        resolveProject: async () => ({ projectAbsPath: project.projectAbsPath }),
      },
      port,
    );
    previewOrigin = `http://127.0.0.1:${port}`;
    previewToken = signPreviewToken(projectId);

    const page = await fetch(`${previewOrigin}/p/${sceneId}/index.html?t=${previewToken}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('bundle.js');

    const script = await fetch(`${previewOrigin}/p/${sceneId}/bundle.js?t=${previewToken}`);
    expect(script.status).toBe(200);
    expect(await script.text()).toBe(bundle);

    const denied = await fetch(`${previewOrigin}/p/${sceneId}/index.html`);
    expect(denied.status).toBe(403);

    // Keep the server for the browser check; close it afterwards.
    afterAll(async () => new Promise<void>((resolve) => server.close(() => resolve())));
  });

  it('plays the generated clip in a browser (not a placeholder)', async (context) => {
    let browser: import('@playwright/test').Browser | undefined;
    try {
      const { chromium: launcher } = await import('@playwright/test');
      browser = await launcher.launch();
    } catch (error) {
      context.skip(`No headless browser available: ${String(error)}`);
      return;
    }
    try {
      const page = await browser.newPage();
      await page.goto(`${previewOrigin}/p/${sceneId}/index.html?t=${previewToken}`);
      await page.waitForFunction(() => document.querySelector('#root')?.childElementCount, null, {
        timeout: 20_000,
      });
      const text = await page.evaluate(() => document.body.innerText);
      expect(text).toContain(HEADLINE);
      expect(text).not.toContain('Ready');
    } finally {
      await browser.close();
    }
  }, 60_000);

  it('shows a consistent activity log: finished jobs stop spinning', async () => {
    const events = await projectEvents(projectId);
    expect(events.some((event) => event.type === 'agent-tool')).toBe(true);
    expect(events.some((event) => event.type === 'typecheck')).toBe(true);

    const entries = buildActivityEntries(events);
    const jobStates = new Map<string, string>();
    for (const entry of entries) {
      if (entry.kind === 'job') jobStates.set(entry.jobId, entry.state);
    }
    expect(jobStates.get(generateJobId)).toBe('ok');
    // Every job of the project finished — nothing may be left in a live state.
    const live = entries.filter(
      (entry) =>
        (entry.kind === 'job' && entry.state === 'active') ||
        (entry.kind === 'milestone' && entry.state === 'active') ||
        (entry.kind === 'thinking' && entry.active),
    );
    expect(live.map((entry) => entry.id)).toEqual([]);

    // One job card per job, in its final state.
    const jobCards = entries.filter((entry) => entry.kind === 'job');
    expect(new Set(jobCards.map((entry) => entry.jobId)).size).toBe(jobCards.length);
  });

  it('records verbose worker, command and AI activity', async () => {
    const events = await projectEvents(projectId);
    const types = new Set(events.map((event) => event.type));
    for (const type of ['worker-start', 'worker-finish', 'command', 'agent-message', 'status']) {
      expect(types.has(type), `missing event type ${type}`).toBe(true);
    }
    const commands = events.filter((event) => event.type === 'command');
    expect(commands.some((event) => String(event.command).includes('tsc'))).toBe(true);
    expect(commands.every((event) => typeof event.durationMs === 'number')).toBe(true);
    const finish = events.find(
      (event) => event.type === 'worker-finish' && event.jobId === generateJobId,
    );
    expect(finish?.status).toBe('succeeded');
  });

  it('a failed job ends in an error state without a spinner', async () => {
    const timeline = await container.queries.getSceneTimeline(actor, sceneId);
    const audioTrackId = timeline.tracks.find((track) => track.type === 'audio')!.id;
    const audioItem = await container.commands.createTrackItem(actor, {
      trackId: audioTrackId,
      source: 'prompt',
      prompt: 'Voice over',
      startFrame: 0,
      durationInFrames: 90,
    });
    expect(audioItem.isOk()).toBe(true);
    const queued = await container.commands.queueGenerateItem(actor, {
      itemId: audioItem.isOk() ? audioItem.value.itemId : '',
    });
    expect(queued.isOk()).toBe(true);
    const audioJobId = queued.isOk() ? queued.value.jobId : '';
    await drainQueue(40);

    const events = await projectEvents(projectId);
    const entries = buildActivityEntries(events);
    const states = new Map<string, string>();
    for (const entry of entries) if (entry.kind === 'job') states.set(entry.jobId, entry.state);
    expect(states.get(audioJobId)).toBe('error');

    const live = entries.filter(
      (entry) =>
        (entry.kind === 'job' && entry.state === 'active') ||
        (entry.kind === 'milestone' && entry.state === 'active'),
    );
    expect(live).toEqual([]);
  }, 120_000);

  it('typechecks and bundles 3D components (three.js via @react-three/fiber)', async () => {
    const scene = await container.commands.createScene(actor, {
      projectId,
      title: '3D Scene',
    });
    expect(scene.isOk()).toBe(true);
    if (scene.isErr()) return;
    const sceneId3d = scene.value.id;
    const slug3d = scene.value.slug;

    const timeline = await container.queries.getSceneTimeline(actor, sceneId3d);
    const videoTrackId = timeline.tracks.find((track) => track.type === 'video')!.id;
    const item = await container.commands.createTrackItem(actor, {
      trackId: videoTrackId,
      source: 'prompt',
      prompt: 'A rotating violet wireframe cube floating in dark space, springing in at the start',
      startFrame: 0,
      durationInFrames: 90,
    });
    expect(item.isOk()).toBe(true);
    const itemId3d = item.isOk() ? item.value.itemId : '';

    const project = await container.queries.getProject(actor, projectId);
    await container.workspace.writeItemFile(
      project.projectAbsPath,
      slug3d,
      itemId3d,
      'index.tsx',
      [
        '// 3D item component: three.js through @react-three/fiber.',
        "import React from 'react';",
        "import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';",
        "import { Canvas } from '@react-three/fiber';",
        "import * as THREE from 'three';",
        '',
        'const Cube: React.FC = () => {',
        '  const frame = useCurrentFrame();',
        '  const { durationInFrames } = useVideoConfig();',
        '  const rotation = interpolate(frame, [0, durationInFrames], [0, Math.PI * 2], {',
        "    extrapolateLeft: 'clamp',",
        "    extrapolateRight: 'clamp',",
        '  });',
        '  return (',
        '    <mesh rotation={new THREE.Euler(0, rotation, 0)}>',
        '      <boxGeometry args={[1.6, 1.6, 1.6]} />',
        '      <meshStandardMaterial color="#7c5cff" wireframe />',
        '    </mesh>',
        '  );',
        '};',
        '',
        'export const Item: React.FC = () => (',
        "  <AbsoluteFill style={{ backgroundColor: '#05060a' }}>",
        '    <Canvas>',
        '      <Cube />',
        '      <ambientLight intensity={1} />',
        '    </Canvas>',
        '  </AbsoluteFill>',
        ');',
        '',
        'export default Item;',
        '',
      ].join('\n'),
    );

    // The import allowlist must accept the 3D packages…
    const { createTypeChecker } = await import('@/modules/agent/infrastructure/type-checker');
    const typecheck = await createTypeChecker().checkScene(project.projectAbsPath, slug3d);
    expect(typecheck.ok).toBe(true);

    // …and the preview bundle must build with them.
    const compiled = await container.timeline.compile(sceneId3d);
    expect(compiled.isOk()).toBe(true);
    await drainQueue();
    const bundlePath = path.join(project.projectAbsPath, '.preview', sceneId3d, 'bundle.js');
    const bundle = await fs.readFile(bundlePath, 'utf8');
    expect(bundle).toContain('mountPreview');
    expect(bundle).toContain('WebGLRenderer'); // three.js really bundled in
  }, 120_000);

  it('never shows a misleading "Ready" placeholder when the component file is missing', async () => {
    const project = await container.queries.getProject(actor, projectId);
    // Sabotage: the ready item's component disappears (e.g. a workspace
    // rollback raced the generation).
    const slug = 'smoke-scene';
    await fs.rm(path.join(project.projectAbsPath, 'scenes', slug, 'src', 'items', itemId), {
      recursive: true,
      force: true,
    });

    const compiled = await container.timeline.compile(sceneId);
    expect(compiled.isOk()).toBe(true);

    // The item is demoted to `stale` — the timeline says what is true.
    const timeline = await container.queries.getSceneTimeline(actor, sceneId);
    const demoted = timeline.tracks.flatMap((track) => track.items).find((i) => i.id === itemId);
    expect(demoted?.status).toBe('stale');
    const code = await container.queries.getSceneFileContent(
      actor,
      sceneId,
      'timeline.generated.tsx',
    );
    expect(code).not.toContain(`import Item_${itemId.replace(/-/g, '_')}`);
    expect(code).toContain('Stale');
  });

  it('self-repairs a broken component: quarantines the item, still builds the preview', async () => {
    const scene = await container.commands.createScene(actor, {
      projectId,
      title: 'Broken Scene',
    });
    expect(scene.isOk()).toBe(true);
    if (scene.isErr()) return;
    const sceneIdBroken = scene.value.id;
    const slugBroken = scene.value.slug;

    const timeline = await container.queries.getSceneTimeline(actor, sceneIdBroken);
    const videoTrackId = timeline.tracks.find((track) => track.type === 'video')!.id;
    const item = await container.commands.createTrackItem(actor, {
      trackId: videoTrackId,
      source: 'prompt',
      prompt: 'This component will be written broken to test the preview self-repair.',
      startFrame: 0,
      durationInFrames: 90,
    });
    expect(item.isOk()).toBe(true);
    const itemIdBroken = item.isOk() ? item.value.itemId : '';

    const project = await container.queries.getProject(actor, projectId);
    await container.workspace.writeItemFile(
      project.projectAbsPath,
      slugBroken,
      itemIdBroken,
      'index.tsx',
      'export const broken = { this is not valid typescript',
    );

    // The compile imports the broken component; the preview job must
    // repair the scene instead of dying on the build error.
    const compiled = await container.timeline.compile(sceneIdBroken);
    expect(compiled.isOk()).toBe(true);
    await drainQueue();

    const allJobs = await database.db.select().from(job).all();
    const brokenPreviewJobs = allJobs.filter(
      (jobRow) =>
        jobRow.kind === 'preview' &&
        (jobRow.payload as Record<string, unknown> | null)?.sceneId === sceneIdBroken,
    );
    expect(brokenPreviewJobs.length).toBeGreaterThan(0);
    expect(brokenPreviewJobs.every((jobRow) => jobRow.status === 'succeeded')).toBe(true);

    // The broken item was quarantined…
    const after = await container.queries.getSceneTimeline(actor, sceneIdBroken);
    const brokenItem = after.tracks
      .flatMap((track) => track.items)
      .find((i) => i.id === itemIdBroken);
    expect(brokenItem?.status).toBe('failed');

    // …the repair was narrated, and the scene still plays (placeholder).
    const events = await projectEvents(projectId);
    expect(events.some((event) => event.type === 'build-repair')).toBe(true);
    expect(
      events.some((event) => event.type === 'item-failed' && event.itemId === itemIdBroken),
    ).toBe(true);
    const bundle = await fs.readFile(
      path.join(project.projectAbsPath, '.preview', sceneIdBroken, 'bundle.js'),
      'utf8',
    );
    expect(bundle).toContain('Generation failed');
  }, 120_000);

  it('self-heals a scene whose folder was deleted from disk (the ENOENT case)', async () => {
    // Regenerate the first item so its component is committed again.
    const regen = await container.commands.queueGenerateItem(actor, { itemId });
    expect(regen.isOk()).toBe(true);
    await drainQueue();
    let timeline = await container.queries.getSceneTimeline(actor, sceneId);
    expect(
      timeline.tracks.flatMap((track) => track.items).find((i) => i.id === itemId)?.status,
    ).toBe('ready');

    // The whole scene folder disappears from disk — the exact state behind
    // "ENOENT: no such file or directory, scandir …/scenes/<slug>/src".
    const project = await container.queries.getProject(actor, projectId);
    await fs.rm(path.join(project.projectAbsPath, 'scenes', 'smoke-scene'), {
      recursive: true,
      force: true,
    });

    // Compiling (and the preview build it queues) must self-heal: the
    // sources come back from git, the timeline recompiles, the bundle
    // builds — no raw ENOENT anywhere.
    const compiled = await container.timeline.compile(sceneId);
    expect(compiled.isOk()).toBe(true);
    await drainQueue();

    const allJobs = await database.db.select().from(job).all();
    const scenePreviewJobs = allJobs.filter(
      (jobRow) =>
        jobRow.kind === 'preview' &&
        (jobRow.payload as Record<string, unknown> | null)?.sceneId === sceneId,
    );
    expect(scenePreviewJobs.length).toBeGreaterThan(0);
    expect(scenePreviewJobs.every((jobRow) => jobRow.status === 'succeeded')).toBe(true);

    // The ready item's component was restored from git, not demoted.
    timeline = await container.queries.getSceneTimeline(actor, sceneId);
    const healed = timeline.tracks.flatMap((track) => track.items).find((i) => i.id === itemId);
    expect(healed?.status).toBe('ready');
    const entry = await container.queries.getSceneFileContent(
      actor,
      sceneId,
      `items/${itemId}/index.tsx`,
    );
    expect(entry).toContain('useCurrentFrame');

    // And the rebuilt bundle really plays the component.
    const bundle = await fs.readFile(
      path.join(project.projectAbsPath, '.preview', sceneId, 'bundle.js'),
      'utf8',
    );
    expect(bundle).toContain(HEADLINE);
    expect(bundle).not.toContain('>Ready<');
  }, 120_000);

  it('leaves the workspace in a consistent state', async () => {
    const tmp = await fs.realpath(os.tmpdir());
    expect(tmp.length).toBeGreaterThan(0);
    const jobs = await container.queries.listJobs(actor, projectId);
    expect(jobs.every((job) => ['succeeded', 'failed'].includes(job.status))).toBe(true);
  });
});
