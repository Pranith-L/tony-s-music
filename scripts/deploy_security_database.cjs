// Release only the reviewed security migrations, with transaction rollback on failure.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('../backend/node_modules/pg');
require('../backend/node_modules/dotenv').config({ path: path.join(__dirname, '../backend/.env'), quiet: true });

async function main() {
  const phase = process.argv[2];
  assert.ok(['core', 'compatibility', 'profile'].includes(phase), 'Specify core, compatibility, or profile. Apply profile after verifying the matching frontend deployment.');
  const migrations = phase === 'core'
    ? ['20261128141925_secure_admin_panel.sql', '20261128150841_security_hardening.sql']
    : phase === 'compatibility'
      ? ['20261128154712_preserve_legacy_checkout.sql']
      : ['20261128154717_finalize_profile_security.sql'];
  const connection = new URL(process.env.DIRECT_URL || process.env.DATABASE_URL);
  assert.ok(connection.hostname.includes('mrehomunxqccvcwpkwxd') || connection.username.includes('mrehomunxqccvcwpkwxd'), 'Unexpected database project');
  connection.searchParams.delete('sslmode');
  const output = path.join(__dirname, '../frontend/node_modules/.tmp');
  const ca = fs.readFileSync(path.join(output, 'supabase-db-ca.crt'), 'utf8');
  const db = new Client({ connectionString: connection.toString(), ssl: { rejectUnauthorized: true, ca }, connectionTimeoutMillis: 15000 });
  await db.connect();
  const counts = async () => {
    const { rows: tables } = await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
    const result = {};
    for (const { tablename } of tables) {
      const quoted = tablename.replaceAll('"', '""');
      result[tablename] = Number((await db.query(`SELECT count(*) AS count FROM public."${quoted}"`)).rows[0].count);
    }
    return result;
  };
  try {
    await db.query('BEGIN');
    await db.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='20s'");
    await db.query("SELECT pg_advisory_xact_lock(hashtext('tony-music-security-release'))");
    const before = await counts();
    const policies = (await db.query("SELECT * FROM pg_policies WHERE schemaname='public'")).rows;
    const functions = (await db.query("SELECT p.proname, pg_get_functiondef(p.oid) AS definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('is_admin','handle_new_auth_user','fulfill_order_atomic')")).rows;
    fs.mkdirSync(output, { recursive: true });
    const snapshot = path.join(output, `database-security-before-${phase}.json`);
    if (!fs.existsSync(snapshot)) fs.writeFileSync(snapshot, JSON.stringify({ capturedAt: new Date().toISOString(), before, policies, functions }, null, 2));
    await db.query('CREATE SCHEMA IF NOT EXISTS supabase_migrations');
    await db.query('CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text PRIMARY KEY, statements text[], name text)');
    if (phase === 'profile') {
      assert.equal((await db.query("SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version IN ('20261128141925','20261128150841')")).rows[0].count, '2', 'Core release must be applied first');
    }
    const applied = [];
    for (const filename of migrations) {
      const version = filename.split('_')[0];
      const existing = await db.query('SELECT version FROM supabase_migrations.schema_migrations WHERE version=$1', [version]);
      if (existing.rowCount) continue;
      const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations', filename), 'utf8');
      await db.query(sql);
      await db.query('INSERT INTO supabase_migrations.schema_migrations (version,statements,name) VALUES ($1,$2,$3)', [version, [sql], filename.slice(version.length + 1, -4)]);
      applied.push(filename);
    }
    assert.equal((await db.query("SELECT has_function_privilege('anon','public.fulfill_order_atomic(text,text,text,text,text)','EXECUTE') AS allowed")).rows[0].allowed, false);
    assert.equal((await db.query("SELECT has_table_privilege('anon','public.\"PaymentTransaction\"','SELECT') AS allowed")).rows[0].allowed, false);
    assert.equal((await db.query("SELECT has_table_privilege('authenticated','public.\"PaymentTransaction\"','UPDATE') AS allowed")).rows[0].allowed, false);
    if (phase === 'profile') {
      assert.equal((await db.query("SELECT has_column_privilege('authenticated','public.\"User\"','passwordHash','SELECT') AS allowed")).rows[0].allowed, false);
    }
    const after = await counts();
    assert.deepEqual(after, before, 'Security migrations must preserve application record counts');
    await db.query('COMMIT');
    fs.writeFileSync(path.join(output, `database-security-release-${phase}.json`), JSON.stringify({ appliedAt: new Date().toISOString(), phase, applied, counts: after }, null, 2));
    console.log(JSON.stringify({ phase, applied, recordCountsPreserved: true, paymentRecords: after.PaymentTransaction, purchases: after.Purchase, memberships: after.Subscription }));
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    await db.end();
  }
}

main().catch(error => { console.error('Database security release failed', error.code || error.message); process.exitCode = 1; });
