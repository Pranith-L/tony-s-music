// Security regression checks use synthetic data in one rolled-back transaction.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Client } = require('../backend/node_modules/pg');
require('../backend/node_modules/dotenv').config({ path: path.join(__dirname, '../backend/.env'), quiet: true });

async function main() {
  const connection = new URL(process.env.DIRECT_URL || process.env.DATABASE_URL);
  assert.ok(connection.hostname.includes('mrehomunxqccvcwpkwxd') || connection.username.includes('mrehomunxqccvcwpkwxd'), 'Unexpected database project');
  connection.searchParams.delete('sslmode');
  const ca = fs.readFileSync(process.argv[2] || 'frontend/node_modules/.tmp/supabase-db-ca.crt', 'utf8');
  const db = new Client({ connectionString: connection.toString(), ssl: { rejectUnauthorized: true, ca }, connectionTimeoutMillis: 15000 });
  await db.connect();
  let checks = 0;
  const userId = randomUUID();
  const otherId = randomUUID();
  const orderId = randomUUID();
  async function denied(sql, params = []) {
    await db.query('SAVEPOINT rejected');
    let failure;
    try { await db.query(sql, params); } catch (error) { failure = error; }
    await db.query('ROLLBACK TO SAVEPOINT rejected');
    assert.equal(failure?.code, '42501', 'Database must reject this operation');
    checks++;
  }
  try {
    await db.query('BEGIN');
    await db.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='15s'");
    for (const name of ['20261128141925_secure_admin_panel.sql', '20261128150841_security_hardening.sql', '20261128154712_preserve_legacy_checkout.sql', '20261128154717_finalize_profile_security.sql']) {
      await db.query(fs.readFileSync(path.join(__dirname, '../supabase/migrations', name), 'utf8'));
      if (name.includes('preserve_legacy_checkout')) {
        await db.query('SAVEPOINT legacy_checkout');
        const legacyUser = randomUUID();
        const legacyOrder = randomUUID();
        const legacyEmail = `security-${legacyUser}@example.invalid`;
        await db.query(`INSERT INTO public."User" (id,email,name,"updatedAt") VALUES ($1,$2,'Legacy checkout test',now())`, [legacyUser, legacyEmail]);
        await db.query(`INSERT INTO public."PaymentTransaction" (id,"orderId",gateway,"itemType","customerEmail","amountPaise","updatedAt") VALUES ($1,$1,'CASHFREE','VIP_PASS',$2,29900,now())`, [legacyOrder, legacyEmail]);
        await db.query('SET LOCAL ROLE service_role');
        const legacy = (await db.query("SELECT public.fulfill_order_atomic($1,'CASHFREE',$1,'verified-legacy-payment','CASHFREE') AS result", [legacyOrder])).rows[0].result;
        assert.equal(legacy.success, true); checks++;
        await db.query('RESET ROLE');
        assert.equal((await db.query('SELECT "userId" FROM public."PaymentTransaction" WHERE "orderId"=$1', [legacyOrder])).rows[0].userId, legacyUser); checks++;
        await db.query('ROLLBACK TO SAVEPOINT legacy_checkout');
      }
    }
    await db.query(`INSERT INTO auth.users (id,email,raw_user_meta_data,raw_app_meta_data) VALUES ($1,$2,'{"role":"ADMIN","name":"Security test"}','{}')`, [userId, `security-${userId}@example.invalid`]);
    assert.equal((await db.query('SELECT role FROM public."User" WHERE id=$1', [userId])).rows[0].role, 'USER'); checks++;
    await db.query(`INSERT INTO public."User" (id,email,name,"passwordHash","updatedAt") VALUES ($1,$2,'Other test user','test-hash',now())`, [otherId, `security-${otherId}@example.invalid`]);
    await db.query(`INSERT INTO public."PaymentTransaction" (id,"orderId",gateway,"itemType","userId","amountPaise","updatedAt") VALUES ($1,$1,'CASHFREE','VIP_PASS',$2,29900,now()),($3,$3,'CASHFREE','VIP_PASS',$4,29900,now())`, [orderId, userId, randomUUID(), otherId]);
    await db.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: userId, role: 'authenticated' })]);
    await db.query('SET LOCAL ROLE authenticated');
    await denied(`UPDATE public."User" SET role='ADMIN' WHERE id=$1`, [userId]);
    await denied('SELECT "passwordHash" FROM public."User" WHERE id=$1', [userId]);
    assert.equal((await db.query('SELECT id,email,role FROM public."User" WHERE id=$1', [otherId])).rowCount, 0); checks++;
    await db.query(`UPDATE public."User" SET name='Allowed profile change' WHERE id=$1`, [userId]); checks++;
    assert.equal((await db.query('SELECT id FROM public."PaymentTransaction"')).rowCount, 1); checks++;
    await denied(`UPDATE public."PaymentTransaction" SET status='SUCCESS' WHERE "userId"=$1`, [userId]);
    await denied(`INSERT INTO public."PaymentTransaction" (id,"orderId",gateway,"itemType","userId","amountPaise","updatedAt") VALUES ($1,$1,'CASHFREE','VIP_PASS',$2,1,now())`, [randomUUID(), userId]);
    await denied("SELECT public.fulfill_order_atomic('fake','CASHFREE','fake','fake','CASHFREE')");
    await denied('SELECT public.consume_payment_request_limit($1)', [userId]);
    await db.query('RESET ROLE');
    await db.query('SET LOCAL ROLE anon');
    await denied("SELECT public.fulfill_order_atomic('fake','CASHFREE','fake','fake','CASHFREE')");
    await denied('SELECT id FROM public."PaymentTransaction"');
    await denied('SELECT id,email FROM public."User"');
    await db.query('RESET ROLE');
    await db.query('SET LOCAL ROLE service_role');
    for (let attempt = 0; attempt < 10; attempt++) {
      assert.equal((await db.query('SELECT public.consume_payment_request_limit($1) AS allowed', [userId])).rows[0].allowed, true);
    }
    checks++;
    assert.equal((await db.query('SELECT public.consume_payment_request_limit($1) AS allowed', [userId])).rows[0].allowed, false); checks++;
    assert.equal((await db.query('SELECT public.consume_payment_request_limit($1) AS allowed', [otherId])).rows[0].allowed, true); checks++;
    await db.query('RESET ROLE');
    await db.query("UPDATE private.payment_request_limits SET window_start=now()-interval '16 minutes' WHERE user_id=$1", [userId]);
    await db.query('SET LOCAL ROLE service_role');
    assert.equal((await db.query('SELECT public.consume_payment_request_limit($1) AS allowed', [userId])).rows[0].allowed, true); checks++;
    const fulfilled = (await db.query("SELECT public.fulfill_order_atomic($1,'CASHFREE',$1,'verified-test-payment','CASHFREE') AS result", [orderId])).rows[0].result;
    assert.equal(fulfilled.success, true); checks++;
    const repeated = (await db.query("SELECT public.fulfill_order_atomic($1,'CASHFREE',$1,'verified-test-payment','CASHFREE') AS result", [orderId])).rows[0].result;
    assert.equal(repeated.alreadyFulfilled, true); checks++;
    await db.query('RESET ROLE');
    assert.equal((await db.query(`SELECT id FROM public."Subscription" WHERE "userId"=$1 AND status='ACTIVE'`, [userId])).rowCount, 1); checks++;
    await db.query('SET LOCAL ROLE service_role');
    await db.query('SAVEPOINT wrong_gateway');
    let mismatch;
    try { await db.query("SELECT public.fulfill_order_atomic($1,'INSTAMOJO',$1,'wrong-gateway-payment','INSTAMOJO')", [orderId]); } catch (error) { mismatch = error; }
    await db.query('ROLLBACK TO SAVEPOINT wrong_gateway');
    assert.equal(mismatch?.code, '22023'); checks++;
    console.log(`Passed ${checks} database security checks. All migrations and fixtures are rolled back.`);
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
}
main().catch(error => { console.error('Security database verification failed', error.code || error.message); process.exitCode = 1; });
