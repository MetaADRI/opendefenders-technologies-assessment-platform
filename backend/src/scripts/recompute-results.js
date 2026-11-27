import { config, assertProductionConfig } from '../config.js';
import { getPool, closePool } from '../db.js';
import { recomputeScores } from '../services/scoring.js';

assertProductionConfig();

const pool = getPool();
const dryRun = process.argv.includes('--dry-run');
const { rows } = await pool.query(
  `select id from attempts where status in ('submitted','expired') order by finished_at nulls first`,
);
console.log(`[recompute] ${rows.length} finished attempts found${dryRun ? ' (dry run)' : ''}`);
for (const { id } of rows) {
  if (dryRun) {
    console.log(`[recompute] would update ${id}`);
    continue;
  }
  const totals = await recomputeScores(pool, id);
  console.log(`[recompute] ${id} ${totals.total}/${totals.maxMarks} = ${totals.percentage}% ${totals.grade || ''}`);
}
await closePool();
