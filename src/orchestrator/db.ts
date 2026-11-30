import pg from 'pg';
import { readFileSync } from 'node:fs';
export const pool = (connectionString: string) => new pg.Pool({ connectionString, max: 8, connectionTimeoutMillis: 5000, statement_timeout: 10000, idle_in_transaction_session_timeout: 15000 });
export type DB = pg.Pool;
export type Tx = pg.PoolClient;
export async function transaction<T>(db: DB, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await db.connect();
  try { await tx.query('BEGIN'); const result = await fn(tx); await tx.query('COMMIT'); return result; }
  catch (e) { await tx.query('ROLLBACK'); throw e; }
  finally { tx.release(); }
}
export async function migrate(db: DB) {
  await transaction(db, async tx => {
    await tx.query('SELECT pg_advisory_xact_lock(7286241)');
    await tx.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT clock_timestamp())');
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=1')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/001_control_plane.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(1)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=2')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/002_failure_budget.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(2)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=3')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/003_continuity.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(3)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=4')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/004_archive_trials.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(4)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=5')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/005_auth_connections.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(5)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=6')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/006_session_manager.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(6)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=7')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/007_infocyte.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(7)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=8')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/008_autodesk.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(8)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=9')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/009_autodesk_renewal.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(9)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=10')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/010_bluebeam.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(10)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=11')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/011_runtime_actions.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(11)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=12')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/012_autodesk_actions.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(12)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=13')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/013_action_policy_evidence.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(13)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=14')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/014_collection_integrations.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(14)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=15')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/015_collection_retention.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(15)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=16')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/016_action_api_credentials.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(16)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=17')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/017_auth_token_ownership.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(17)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=18')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/018_action_incidents.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(18)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=19')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/019_lenovo_search.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(19)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=20')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/020_lenovo_commerce.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(20)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=21')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/021_lenovo_assisted.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(21)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=22')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/022_session_observations.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(22)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=23')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/023_auth_transient_recovery.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(23)');
    }
    if (!(await tx.query('SELECT 1 FROM schema_migrations WHERE version=24')).rowCount) {
      await tx.query(readFileSync(new URL('../../migrations/024_lenovo_native_commerce.sql', import.meta.url), 'utf8'));
      await tx.query('INSERT INTO schema_migrations(version) VALUES(24)');
    }
  });
}
