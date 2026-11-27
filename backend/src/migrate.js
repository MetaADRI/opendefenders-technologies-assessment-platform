import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';

export async function runMigrations(pool) {
  const applied = [];
  const dir = config.migrationsDir;
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();

  await pool.query(`create table if not exists schema_migrations (
    filename text primary key,
    applied_at timestamptz not null default now()
  )`);

  const { rows } = await pool.query('select filename from schema_migrations');
  const done = new Set(rows.map((r) => r.filename));

  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(path.join(dir, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(sql);
      await client.query('insert into schema_migrations (filename) values ($1)', [file]);
      await client.query('commit');
      applied.push(file);
      console.log(`[migrate] applied ${file}`);
    } catch (err) {
      await client.query('rollback').catch(() => {});
      throw new Error(`Migration ${file} failed: ${err.message}`);
    } finally {
      client.release();
    }
  }
  return applied;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const { getPool, closePool } = await import('./db.js');
  try {
    const applied = await runMigrations(getPool());
    console.log(applied.length ? `[migrate] done: ${applied.join(', ')}` : '[migrate] already up to date');
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
