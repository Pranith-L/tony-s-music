const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const bcrypt = require('../backend/node_modules/bcryptjs');
const { Client } = require('../backend/node_modules/pg');
const { createClient } = require('../frontend/node_modules/@supabase/supabase-js');
require('../backend/node_modules/dotenv').config({ path: path.join(__dirname, '../backend/.env'), quiet: true });

async function main() {
  const file = path.join(__dirname, '../admin.txt');
  const original = fs.readFileSync(file, 'utf8');
  const email = original.match(/^email\s*=\s*(.+)$/mi)?.[1].trim();
  const password = original.match(/^password\s*=\s*(.+)$/mi)?.[1].trim();
  assert.ok(email && password, 'Administrator credential format is invalid');
  const client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const login = await client.auth.signInWithPassword({ email: email.toLowerCase(), password });
  assert.ok(!login.error && login.data.user, 'Administrator sign-in failed');
  const identity = login.data.user;
  const profile = await client.from('User').select('id,role').eq('id', identity.id).single();
  assert.ok(!profile.error && profile.data.role === 'ADMIN', 'Verified administrator profile required');
  const replacement = randomBytes(32).toString('base64url');
  const recovery = path.join(__dirname, '../frontend/node_modules/.tmp/admin-password-rotation-pending.json');
  assert.ok(!fs.existsSync(recovery), 'A previous rotation requires recovery before retrying');
  fs.writeFileSync(recovery, JSON.stringify({ userId: identity.id, replacement }), { flag: 'wx' });
  const updated = await client.auth.updateUser({ password: replacement });
  if (updated.error) {
    fs.unlinkSync(recovery);
    throw new Error('Supabase rejected the password update');
  }
  const next = original.replace(/^(password\s*=\s*)[^\r\n]+/mi, (_match, prefix) => prefix + replacement);
  fs.writeFileSync(file, next);
  const connection = new URL(process.env.DIRECT_URL || process.env.DATABASE_URL);
  assert.ok(connection.hostname.includes('mrehomunxqccvcwpkwxd') || connection.username.includes('mrehomunxqccvcwpkwxd'), 'Unexpected database project');
  connection.searchParams.delete('sslmode');
  const db = new Client({ connectionString: connection.toString(), ssl: { rejectUnauthorized: true, ca: fs.readFileSync(path.join(__dirname, '../frontend/node_modules/.tmp/supabase-db-ca.crt'), 'utf8') }, connectionTimeoutMillis: 15000 });
  await db.connect();
  try {
    const hash = await bcrypt.hash(replacement, 12);
    const result = await db.query('UPDATE public."User" SET "passwordHash"=$1,"updatedAt"=now() WHERE id=$2 AND role=\'ADMIN\'', [hash, identity.id]);
    assert.equal(result.rowCount, 1, 'Legacy administrator credential synchronization failed');
  } finally {
    await db.end();
  }
  const verify = await client.auth.signInWithPassword({ email: email.toLowerCase(), password: replacement });
  assert.ok(!verify.error && verify.data.user?.id === identity.id, 'Replacement password verification failed');
  const logout = await client.auth.signOut({ scope: 'global' });
  assert.ok(!logout.error, 'Session revocation failed');
  fs.unlinkSync(recovery);
  console.log('Administrator password rotated, legacy hash synchronized, replacement sign-in verified, and refresh sessions revoked. The replacement is saved in the ignored admin.txt file.');
}

main().catch(error => { console.error('Administrator rotation stopped', error.code || error.message); process.exitCode = 1; });
