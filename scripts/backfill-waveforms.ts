/**
 * Backfills asset.waveform for audio assets uploaded before the waveform
 * feature. Run with: pnpm exec tsx scripts/backfill-waveforms.ts
 */
import { eq } from 'drizzle-orm';
import { createDatabase } from '@/server/db/db';
import { asset } from '@/server/db/schema';
import { env } from '@/env';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createWaveformComputer } from '@/modules/assets/infrastructure/asset-store';

const main = async (): Promise<void> => {
  const db = createDatabase(env.DATABASE_PATH).db;
  const rows = await db.select().from(asset).where(eq(asset.kind, 'audio')).all();
  const pending = rows.filter((row) => row.waveform == null);
  console.log(`audio assets: ${rows.length} total, ${pending.length} without waveform`);

  const computer = createWaveformComputer();
  let updated = 0;
  for (const row of pending) {
    // Workspaces live at <WORKSPACE_ROOT>/<userId>/<projectId>/assets/...
    let abs: string | undefined;
    for (const entry of await fs
      .readdir(env.WORKSPACE_ROOT, { withFileTypes: true })
      .catch(() => [])) {
      const candidate = path.join(env.WORKSPACE_ROOT, entry.name, row.projectId, row.relativePath);
      if (
        await fs
          .stat(candidate)
          .then(() => true)
          .catch(() => false)
      )
        abs = candidate;
    }
    if (!abs) {
      console.log(`  skip ${row.id}: file not found (${row.relativePath})`);
      continue;
    }
    const bytes = new Uint8Array(await fs.readFile(abs));
    const peaks = await computer.compute(bytes);
    if (!peaks) {
      console.log(`  skip ${row.id}: undecodable`);
      continue;
    }
    await db.update(asset).set({ waveform: peaks }).where(eq(asset.id, row.id));
    updated += 1;
    console.log(`  ok ${row.id}: ${peaks.length} peaks from ${path.basename(abs)}`);
  }
  console.log(`done: ${updated} assets updated`);
  process.exit(0);
};

void main();
