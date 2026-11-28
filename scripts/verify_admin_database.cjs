// Validate the admin migration and permissions inside one rolled-back transaction.
// Supply a Supabase database CA certificate as the first argument if required.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Client } = require('../backend/node_modules/pg');
require('../backend/node_modules/dotenv').config({ path: path.join(__dirname, '../backend/.env'), quiet: true });

async function main() {
  const connection = new URL(process.env.DIRECT_URL || process.env.DATABASE_URL);
  connection.searchParams.delete('sslmode');
  const defaultCa = path.join(__dirname, '../frontend/node_modules/.tmp/supabase-db-ca.crt');
  const caFile = process.argv[2] || process.env.SUPABASE_DB_CA_FILE || (fs.existsSync(defaultCa) ? defaultCa : undefined);
  const ssl = { rejectUnauthorized: true, ...(caFile ? { ca: fs.readFileSync(caFile, 'utf8') } : {}) };
  const client = new Client({ connectionString: connection.toString(), ssl, connectionTimeoutMillis: 10000 });
  await client.connect();
  let assertions = 0;
  const denied = async (sql, params) => {
    await client.query('SAVEPOINT denied_operation');
    let failure;
    try { await client.query(sql, params); } catch (error) { failure = error; }
    await client.query('ROLLBACK TO SAVEPOINT denied_operation');
    assert.equal(failure?.code, '42501', 'Operation must be rejected by the database');
    assertions++;
  };
  const userId = randomUUID();
  const adminId = randomUUID();
  const trackId = randomUUID();
  const albumId = randomUUID();
  const videoId = randomUUID();
  const purchaseId = randomUUID();
  const subscriptionId = randomUUID();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '10s'");
    await client.query(fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261128141925_secure_admin_panel.sql'), 'utf8'));
    // A signup's user-editable metadata must never create an administrator.
    await client.query(`INSERT INTO auth.users (id,email,raw_user_meta_data,raw_app_meta_data)
      VALUES ($1,$2,'{"name":"Admin audit listener","role":"ADMIN"}','{}')`, [userId, `audit-${userId}@example.invalid`]);
    const profile = await client.query('SELECT role FROM public."User" WHERE id=$1', [userId]);
    assert.equal(profile.rows[0].role, 'USER'); assertions++;
    await client.query(`INSERT INTO public."User" (id,email,name,role,"updatedAt") VALUES ($1,$2,'Admin audit administrator','ADMIN',now())`, [adminId, `audit-${adminId}@example.invalid`]);
    const actAs = async id => {
      await client.query('RESET ROLE');
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id, role: 'authenticated' })]);
      await client.query('SET LOCAL ROLE authenticated');
    };
    await actAs(userId);
    assert.equal((await client.query('SELECT public.is_admin() AS allowed')).rows[0].allowed, false); assertions++;
    await denied('UPDATE public."User" SET role=\'ADMIN\' WHERE id=$1', [userId]);
    await denied('SELECT public.admin_save_settings(\'{"audit":"denied"}\'::jsonb)');
    await denied('SELECT public.admin_review_payment(\'PURCHASE\',$1,true)', [purchaseId]);
    await denied(`INSERT INTO public."Track" (id,slug,"titleTelugu","titleEnglish","audioUrl","updatedAt")
      VALUES ($1,$1,'Audit','Audit','https://example.invalid/audio.mp3',now())`, [trackId]);
    await client.query('UPDATE public."User" SET name=\'Updated listener name\' WHERE id=$1', [userId]); assertions++;

    await actAs(adminId);
    assert.equal((await client.query('SELECT public.is_admin() AS allowed')).rows[0].allowed, true); assertions++;
    await client.query(`INSERT INTO public."Album" (id,slug,"titleTelugu","titleEnglish","coverImage","updatedAt") VALUES ($1,$1,'Audit','Audit','/covers/audit.jpg',now())`, [albumId]);
    await client.query(`INSERT INTO public."Track" (id,slug,"titleTelugu","titleEnglish","audioUrl","albumId",status,"updatedAt") VALUES ($1,$1,'Audit','Audit','https://example.invalid/audio.mp3',$2,'DRAFT',now())`, [trackId, albumId]);
    assert.equal((await client.query('SELECT id FROM public."Track" WHERE id=$1', [trackId])).rowCount, 1); assertions++;
    await client.query(`UPDATE public."Track" SET "titleEnglish"='Edited audit song' WHERE id=$1`, [trackId]);
    await client.query(`INSERT INTO public."Video" (id,"youtubeId",title,thumbnail,"updatedAt") VALUES ($1,$2,'Audit','https://example.invalid/thumb.jpg',now())`, [videoId, randomUUID().slice(0, 11)]);
    await client.query('SELECT public.admin_save_settings($1::jsonb)', [JSON.stringify({ [`audit-${trackId}`]: 'saved' })]);
    assert.equal((await client.query('SELECT value FROM public."SiteSetting" WHERE key=$1', [`audit-${trackId}`])).rows[0].value, 'saved'); assertions++;

    await client.query(`INSERT INTO public."Purchase" (id,"userId","trackId",status) VALUES ($1,$2,$3,'PENDING')`, [purchaseId, userId, trackId]);
    await client.query('SELECT public.admin_review_payment(\'PURCHASE\',$1,true)', [purchaseId]);
    assert.equal((await client.query('SELECT status FROM public."Purchase" WHERE id=$1', [purchaseId])).rows[0].status, 'SUCCESS'); assertions++;
    assert.equal((await client.query('SELECT id FROM public."Entitlement" WHERE "userId"=$1 AND "trackId"=$2', [userId, trackId])).rowCount, 1); assertions++;
    // A repeated decision must not mutate a completed payment.
    await client.query('SAVEPOINT repeated_review');
    let repeatedError;
    try { await client.query('SELECT public.admin_review_payment(\'PURCHASE\',$1,false)', [purchaseId]); } catch (error) { repeatedError = error; }
    await client.query('ROLLBACK TO SAVEPOINT repeated_review');
    assert.equal(repeatedError?.code, '22023'); assertions++;
    await client.query(`INSERT INTO public."Subscription" (id,"userId",status,"currentPeriodEnd","updatedAt") VALUES ($1,$2,'PENDING',now(),now())`, [subscriptionId, userId]);
    await client.query('SELECT public.admin_review_payment(\'SUBSCRIPTION\',$1,true)', [subscriptionId]);
    const subscription = (await client.query('SELECT status,"currentPeriodEnd">now() AS valid FROM public."Subscription" WHERE id=$1', [subscriptionId])).rows[0];
    assert.equal(subscription.status, 'ACTIVE'); assert.equal(subscription.valid, true); assertions++;
    await client.query('DELETE FROM public."Video" WHERE id=$1', [videoId]);
    await client.query('DELETE FROM public."Album" WHERE id=$1', [albumId]);
    assert.equal((await client.query('SELECT "albumId" FROM public."Track" WHERE id=$1', [trackId])).rows[0].albumId, null); assertions++;
    await client.query('DELETE FROM public."Track" WHERE id=$1', [trackId]); assertions++;
    await actAs(userId);
    assert.equal((await client.query('SELECT id FROM public."User" WHERE id=$1', [adminId])).rowCount, 0); assertions++;
    await client.query('RESET ROLE');
    await client.query('SET LOCAL ROLE anon');
    await denied('SELECT public.admin_review_payment(\'PURCHASE\',$1,true)', [purchaseId]);
    console.log(`Passed ${assertions} admin database checks. All migration and fixture changes are being rolled back.`);
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
}

main().catch(error => {
  console.error(`Admin database verification failed. ${error.message}`);
  process.exitCode = 1;
});
