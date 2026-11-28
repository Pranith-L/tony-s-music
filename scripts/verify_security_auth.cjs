const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../frontend/node_modules/typescript');
const jwt = require('../backend/node_modules/jsonwebtoken');

async function main() {
  let checks = 0;
  let profile = { id: 'buyer', email: 'buyer@example.invalid', name: 'Buyer', role: 'USER' };
  let unavailable = false;
  const secret = 'isolated-security-test-secret-32-characters';
  const exports = {};
  const modules = {
    jsonwebtoken: jwt,
    '../security.js': { signingSecret: () => secret },
    '../prisma.js': { prisma: { user: { findUnique: async ({ where }) => {
      if (unavailable) throw new Error('Simulated database outage');
      return profile?.id === where.id ? profile : null;
    } } } },
    '../supabase.js': { supabase: { auth: { getUser: async token => ({ data: { user: token === 'valid-supabase' ? { id: 'buyer', user_metadata: { role: 'ADMIN' } } : null }, error: token === 'valid-supabase' ? null : {} }) } } },
  };
  const source = fs.readFileSync(path.join(__dirname, '../backend/src/middleware/auth.ts'), 'utf8');
  const javascript = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  vm.runInNewContext(javascript, { exports, require: name => {
    if (!(name in modules)) throw new Error(`Unexpected import ${name}`);
    return modules[name];
  } });
  const resolve = exports.resolveUserFromToken;
  assert.equal(await resolve(''), null); checks++;
  const forged = jwt.sign({ id: 'buyer', role: 'ADMIN' }, 'exposed-old-secret');
  assert.equal(await resolve(forged), null); checks++;
  const inflated = jwt.sign({ id: 'buyer', role: 'ADMIN' }, secret);
  assert.equal((await resolve(inflated)).role, 'USER'); checks++;
  assert.equal((await resolve('valid-supabase')).role, 'USER'); checks++;
  unavailable = true;
  assert.equal(await resolve(inflated), null);
  assert.equal(await resolve('valid-supabase'), null); checks += 2;
  unavailable = false;
  profile = null;
  assert.equal(await resolve(inflated), null); checks++;
  assert.equal(await resolve('valid-supabase'), null); checks++;
  profile = { id: 'buyer', role: 'ADMIN' };
  assert.equal((await resolve('valid-supabase')).role, 'ADMIN'); checks++;
  const expired = jwt.sign({ id: 'buyer', exp: 1 }, secret);
  assert.equal(await resolve(expired), null); checks++;
  console.log(`Passed ${checks} authentication security checks using isolated mocks.`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
