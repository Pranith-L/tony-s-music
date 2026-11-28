const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../frontend/node_modules/typescript');

async function main() {
  let checks = 0;
  for (const name of ['api', 'hyper-responder']) {
    let handler;
    let actor;
    let reads = 0;
    const database = {
      auth: { getUser: async token => token === 'valid-token'
        ? { data: { user: { id: 'audit-user' } }, error: null }
        : { data: { user: null }, error: { message: 'Invalid token' } } },
      from(table) {
        reads++;
        if (table === 'User') return { select: () => ({ eq: () => ({ single: async () => ({ data: { role: actor }, error: null }) }) }) };
        return { select: () => ({ order: async () => ({ data: [], error: null }) }) };
      },
    };
    const source = fs.readFileSync(path.join(__dirname, `../supabase/functions/${name}/index.ts`), 'utf8')
      .replace(/^import .*;\r?\n/gm, '');
    const javascript = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
    vm.runInNewContext(javascript, {
      createClient: () => database,
      Deno: { env: { get: key => key === 'SUPABASE_SECRET_KEY' ? 'audit-server-secret' : '' }, serve: fn => { handler = fn; } },
      Request, Response, URL, TextEncoder, Uint8Array, crypto: require('node:crypto').webcrypto, console,
    });
    const request = authorization => new Request(`https://example.invalid/functions/v1/${name}/admin/payments`, { headers: authorization ? { authorization } : {} });
    const anonymous = await handler(request());
    assert.equal(anonymous.status, 401); assert.equal(reads, 0); checks++;
    const invalid = await handler(request('Bearer invalid-token'));
    assert.equal(invalid.status, 401); assert.equal(reads, 0); checks++;
    actor = 'USER';
    const listener = await handler(request('Bearer valid-token'));
    assert.equal(listener.status, 403); assert.equal(reads, 1); checks++;
    actor = 'ADMIN';
    const admin = await handler(request('Bearer valid-token'));
    assert.equal(admin.status, 200);
    assert.deepEqual((await admin.json()).transactions, []); checks++;
  }
  console.log(`Passed ${checks} payment dashboard Edge Function access checks.`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
