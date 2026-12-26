// One small interface over two drivers:
//   - node-postgres Pool for real Postgres (dev, prod)
//   - PGlite (real Postgres compiled to WASM) for tests and zero-setup demos
// Both expose: query(sql, params) -> { rows }, tx(fn), exec(multiSql), close().

import pg from 'pg';

export async function createDb({ url, pglite = false, dir, max = 10 } = {}) {
  if (pglite) return createPglite(dir);
  if (!url) throw new Error('DATABASE_URL is required (or set DB_DRIVER=pglite)');
  return createPool(url, max);
}

function createPool(url, max) {
  const pool = new pg.Pool({ connectionString: url, max, idleTimeoutMillis: 30_000 });
  return {
    driver: 'pg',
    query: (sql, params = []) => pool.query(sql, params),
    exec: (sql) => pool.query(sql),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn({ query: (s, p = []) => client.query(s, p) });
        await client.query('COMMIT');
        return out;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    async ping() {
      await pool.query('SELECT 1');
    },
    close: () => pool.end(),
  };
}

async function createPglite(dir) {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dir) (await import('node:fs')).mkdirSync(dir, { recursive: true });
  const db = new PGlite(dir);
  await db.waitReady;
  return {
    driver: 'pglite',
    query: (sql, params = []) => db.query(sql, params),
    exec: (sql) => db.exec(sql),
    tx: (fn) => db.transaction((t) => fn({ query: (s, p = []) => t.query(s, p) })),
    async ping() {
      await db.query('SELECT 1');
    },
    close: () => db.close(),
  };
}
