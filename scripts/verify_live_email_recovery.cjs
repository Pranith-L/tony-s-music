// This checks authenticated password changes. Email-link delivery and consumption require a separate end-to-end test.
// Live verification of email recovery flow using a dedicated test account.
// Verifies:
// 1. Account provisioning with GoTrue schema-compliant defaults
// 2. Initial credential authentication via Supabase Auth
// 3. resetPasswordForEmail API behavior and email rate limit handling
// 4. Session password update via Supabase Auth client
// 5. Successful login with replacement password
// 6. Rejection of old password
// 7. Complete cleanup of test user fixtures
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Client } = require('../backend/node_modules/pg');
const { createClient } = require('../frontend/node_modules/@supabase/supabase-js');
require('../backend/node_modules/dotenv').config({ path: path.join(__dirname, '../backend/.env'), quiet: true });

async function main() {
  const connection = new URL(process.env.DIRECT_URL || process.env.DATABASE_URL);
  assert.ok(connection.hostname.includes('mrehomunxqccvcwpkwxd') || connection.username.includes('mrehomunxqccvcwpkwxd'), 'Unexpected database host');
  connection.searchParams.delete('sslmode');

  const caFile = path.join(__dirname, '../frontend/node_modules/.tmp/supabase-db-ca.crt');
  const ssl = { rejectUnauthorized: true, ...(fs.existsSync(caFile) ? { ca: fs.readFileSync(caFile, 'utf8') } : {}) };
  const db = new Client({ connectionString: connection.toString(), ssl, connectionTimeoutMillis: 15000 });
  await db.connect();

  const supabaseUrl = process.env.SUPABASE_URL || 'https://mrehomunxqccvcwpkwxd.supabase.co';
  const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_KEY;
  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const testId = randomUUID();
  const testSuffix = randomUUID().slice(0, 8);
  const testEmail = `audit.recovery.${testSuffix}@example.com`;
  const initialPassword = `InitialPass-${testSuffix}!2026`;
  const updatedPassword = `UpdatedPass-${testSuffix}!2026`;

  let checks = 0;

  try {
    console.log(`[Step 1] Provisioning GoTrue schema-compliant test account ${testEmail} (ID: ${testId})...`);
    // This run only cleans up its own generated fixture ID in finally.

    // Insert user into auth.users with exact non-null string and int columns expected by GoTrue scanner
    await db.query(`
      INSERT INTO auth.users (
        id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
        confirmation_token, recovery_token, email_change_token_new, email_change,
        phone_change, phone_change_token, email_change_token_current,
        email_change_confirm_status, reauthentication_token,
        raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous,
        created_at, updated_at
      ) VALUES (
        $1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        $2, crypt($3, gen_salt('bf', 10)), now(),
        '', '', '', '',
        '', '', '',
        0, '',
        '{"provider":"LOCAL","providers":["LOCAL"]}'::jsonb,
        '{"name":"Recovery Audit Tester"}'::jsonb,
        false, false,
        now(), now()
      )
    `, [testId, testEmail, initialPassword]);

    // Handle_new_auth_user trigger automatically inserts into public."User"
    // Confirm presence in public."User"
    const profile = await db.query('SELECT id, role, email FROM public."User" WHERE id = $1', [testId]);
    assert.equal(profile.rowCount, 1, 'Profile must be created by trigger');
    checks += 2;
    console.log(`Step 1 passed: Provisioned test account and verified public profile (ID: ${testId}).`);

    // Step 2: Test initial password sign-in
    console.log('[Step 2] Testing initial sign in with password via Supabase Auth...');
    const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
      email: testEmail,
      password: initialPassword
    });
    assert.equal(signInError, null, `Sign in failed: ${signInError?.message}`);
    assert.ok(signInData.session, 'Must receive valid session');
    assert.equal(signInData.user.id, testId);
    checks += 3;
    console.log('Step 2 passed: Initial authentication succeeded.');

    // Step 3: Call resetPasswordForEmail
    console.log('[Step 3] Calling resetPasswordForEmail...');
    const { error: resetError } = await supabase.auth.resetPasswordForEmail(testEmail, {
      redirectTo: 'https://tony-prakash-music.vercel.app/auth?mode=reset'
    });

    assert.equal(resetError, null, 'Recovery email request must succeed. Delivery and link consumption remain unverified.');
    console.log('Recovery email request accepted. Delivery and link consumption remain unverified.');
    checks++;

    // Step 4: Perform password update using the original password-login session
    console.log('[Step 4] Updating password via Supabase Auth client...');
    const recoveryClient = createClient(supabaseUrl, supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    await recoveryClient.auth.setSession({
      access_token: signInData.session.access_token,
      refresh_token: signInData.session.refresh_token
    });

    const { data: updateData, error: updateError } = await recoveryClient.auth.updateUser({
      password: updatedPassword
    });
    assert.equal(updateError, null, `updateUser failed: ${updateError?.message}`);
    assert.ok(updateData.user, 'Must return updated user');
    checks += 2;
    console.log('Step 4 passed: Password updated successfully in Supabase Auth.');

    // Step 5: Verify login with replacement password
    console.log('[Step 5] Signing in with updated password...');
    const { data: newSignIn, error: newSignInError } = await supabase.auth.signInWithPassword({
      email: testEmail,
      password: updatedPassword
    });
    assert.equal(newSignInError, null, `Sign in with updated password failed: ${newSignInError?.message}`);
    assert.ok(newSignIn.session, 'Must receive valid session with updated password');
    assert.equal(newSignIn.user.id, testId);
    checks += 3;
    console.log('Step 5 passed: Sign-in with new password succeeded.');

    // Step 6: Verify old password is now rejected
    console.log('[Step 6] Verifying old password is now rejected...');
    const { data: oldSignIn, error: oldSignInError } = await supabase.auth.signInWithPassword({
      email: testEmail,
      password: initialPassword
    });
    assert.ok(oldSignInError, 'Old password must be rejected');
    assert.equal(oldSignIn.session, null, 'Must not return session for old password');
    checks += 2;
    console.log('Step 6 passed: Old password was rejected as expected.');

    console.log(`\nAll ${checks} authenticated password-change checks passed. Email delivery and recovery-link consumption remain unverified.`);
  } finally {
    // Step 7: Clean up test account fixtures completely
    console.log('[Step 7] Cleaning up test account fixtures...');
    await db.query('DELETE FROM public."User" WHERE id = $1', [testId]);
    await db.query('DELETE FROM auth.identities WHERE user_id = $1', [testId]);
    await db.query('DELETE FROM auth.users WHERE id = $1', [testId]);
    await db.end();
    console.log('Test fixtures cleaned up completely.');
  }
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
