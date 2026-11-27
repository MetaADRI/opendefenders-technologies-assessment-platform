import { config, assertProductionConfig } from './config.js';
import { getPool, closePool } from './db.js';
import { runMigrations } from './migrate.js';
import { createApp } from './app.js';
import { expireAllOverdue } from './services/exam.js';
import { recomputeStoredGrades } from './services/results.js';

assertProductionConfig();

const pool = getPool();
await runMigrations(pool);
await recomputeStoredGrades(pool);

const app = createApp(pool);
const server = app.listen(config.port, () => {
  console.log(`[api] AssessHub listening on :${config.port} (${config.nodeEnv})`);
});

const expiryJob = setInterval(() => {
  expireAllOverdue(pool).catch((err) => console.error('[expiry] job failed', err.message));
}, 60_000);
expiryJob.unref();

async function shutdown(signal) {
  console.log(`[api] ${signal} received, shutting down`);
  clearInterval(expiryJob);
  server.close(async () => {
    await closePool().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
