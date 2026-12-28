/**
 * Crash-simulation utility: plants jobs in exactly the states a kill -9
 * leaves behind, straight into the database, so boot recovery can be
 * exercised by hand:
 *
 *   node scripts/plant-crash.mjs   # then restart the worker and watch the log
 *
 *   - job-resume: running, 1 attempt   → boot recovery resumes it
 *   - job-poison: running, capped      → boot recovery quarantines it
 *   - job-failed: failed, 1 attempt     → boot recovery retries it
 */
import Database from 'better-sqlite3';

const db = new Database('data/studio.db');
db.pragma('journal_mode = WAL');

const projectId = db.prepare('SELECT id FROM project ORDER BY created_at DESC LIMIT 1').get()
  ?.id;
if (!projectId) throw new Error('no project found');
console.log('project:', projectId);

const now = Date.now();
const plant = (id, status, attempts, error) => {
  db.prepare('DELETE FROM job WHERE id = ?').run(id);
  db.prepare('DELETE FROM job_event WHERE job_id = ?').run(id);
  db
    .prepare(
      `INSERT INTO job (id, project_id, kind, status, payload, error, attempts, created_at, updated_at)
       VALUES (?, ?, 'preview', ?, '{}', ?, ?, ?, ?)`,
    )
    .run(id, projectId, status, error, attempts, now, now);
};

plant('e2e-job-resume', 'running', 1, null);
plant('e2e-job-poison', 'running', 3, null);
plant('e2e-job-failed', 'failed', 1, 'planted failure for the recovery e2e');

const rows = db.prepare("SELECT id, status, attempts FROM job WHERE id LIKE 'e2e-job-%'").all();
console.log(JSON.stringify(rows, null, 2));
db.close();
