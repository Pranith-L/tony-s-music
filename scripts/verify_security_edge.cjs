const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto, createHmac } = require('node:crypto');
const ts = require('../frontend/node_modules/typescript');

async function main() {
  let checks = 0;
  for (const name of ['api', 'hyper-responder']) {
    let handler;
    let owner = 'buyer';
    let allowed = false;
    let fulfillmentError = false;
    let fulfillments = 0;
    let providerCalls = 0;
    const transaction = { orderId: 'audit-order', userId: 'buyer', gateway: 'CASHFREE', gatewayOrderId: 'cf-order', amountPaise: 29900, currency: 'INR', status: 'PENDING', itemType: 'VIP_PASS' };
    const database = {
      auth: { getUser: async token => ({ data: { user: token === 'valid' ? { id: 'buyer', email: 'buyer@example.invalid' } : null }, error: token === 'valid' ? null : {} }) },
      rpc: async functionName => {
        if (functionName === 'consume_payment_request_limit') return { data: allowed, error: null };
        fulfillments++;
        return { data: fulfillmentError ? null : { success: true }, error: fulfillmentError ? { message: 'Simulated atomic failure' } : null };
      },
      from(table) {
        const filters = {};
        const query = {
          select() { return query; },
          eq(field, value) { filters[field] = value; return query; },
          async maybeSingle() {
            if (table === 'PaymentTransaction') return { data: filters.userId && filters.userId !== owner ? null : { ...transaction, userId: owner }, error: null };
            return { data: { id: 'buyer' }, error: null };
          },
          async single() { return query.maybeSingle(); },
          async insert() { return { error: null }; },
          update() { return query; },
          then(resolve) { resolve({ data: [], error: null }); },
        };
        return query;
      },
    };
    const source = fs.readFileSync(path.join(__dirname, `../supabase/functions/${name}/index.ts`), 'utf8').replace(/^import .*;\r?\n/gm, '');
    const javascript = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
    vm.runInNewContext(javascript, {
      createClient: () => database,
      Deno: { env: { get: key => ({ SUPABASE_SECRET_KEY: 'test-server-secret', CASHFREE_APP_ID: 'test-app', CASHFREE_SECRET_KEY: 'test-webhook-secret' }[key] || '') }, serve: fn => { handler = fn; } },
      Request, Response, URL, URLSearchParams, TextEncoder, Uint8Array, crypto: webcrypto, atob, btoa,
      fetch: async () => { providerCalls++; return new Response(JSON.stringify({ message: 'Provider refused' }), { status: 502 }); },
      console: { log() {}, warn() {}, error() {} },
    });
    function request(endpoint, body, authenticated = false) {
      return new Request(`https://example.invalid/functions/v1/${name}${endpoint}`, {
        method: body ? 'POST' : 'GET',
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(authenticated ? { authorization: 'Bearer valid' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    }
    for (const [endpoint, body] of [
      ['/payments/create-unified-order', { itemType: 'VIP_PASS', gateway: 'CASHFREE' }],
      ['/payments/verify-unified-payment', { orderId: 'audit-order' }],
      ['/payments/order/audit-order', null],
    ]) {
      assert.equal((await handler(request(endpoint, body))).status, 401); checks++;
    }
    owner = 'another-user';
    assert.equal((await handler(request('/payments/verify-unified-payment', { orderId: 'audit-order' }, true))).status, 404); checks++;
    assert.equal((await handler(request('/payments/order/audit-order', null, true))).status, 404); checks++;
    owner = 'buyer';
    assert.equal((await handler(request('/payments/create-unified-order', { itemType: 'VIP_PASS', gateway: 'CASHFREE' }, true))).status, 429);
    assert.equal(providerCalls, 0); checks++;
    allowed = true;
    assert.equal((await handler(request('/payments/create-unified-order', { itemType: 'VIP_PASS', gateway: 'CASHFREE' }, true))).status, 502); checks++;
    assert.equal((await handler(request('/payments/verify-unified-payment', { orderId: 'audit-order', gateway: 'INSTAMOJO' }, true))).status, 400); checks++;
    assert.equal((await handler(request('/payments/cashfree-webhook', {}))).status, 400); checks++;
    assert.equal((await handler(new Request(`https://example.invalid/functions/v1/${name}/payments/instamojo-webhook`, { method: 'POST', body: new URLSearchParams({ status: 'Credit' }) }))).status, 403); checks++;

    async function webhook(amount) {
      const body = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: 'audit-order', cf_order_id: 'cf-order', order_amount: 299, order_currency: 'INR' }, payment: { cf_payment_id: 'real-payment-id', payment_status: 'SUCCESS', payment_amount: amount, payment_currency: 'INR' } } });
      const timestamp = String(Date.now());
      const signature = createHmac('sha256', 'test-webhook-secret').update(timestamp + body).digest('base64');
      return handler(new Request(`https://example.invalid/functions/v1/${name}/payments/cashfree-webhook`, { method: 'POST', headers: { 'x-webhook-signature': signature, 'x-webhook-timestamp': timestamp }, body }));
    }
    assert.equal((await webhook(1)).status, 500);
    assert.equal(fulfillments, 0); checks++;
    fulfillmentError = true;
    assert.equal((await webhook(299)).status, 500); checks++;
    fulfillmentError = false;
    assert.equal((await webhook(299)).status, 200);
    assert.equal(fulfillments, 2); checks++;
  }
  console.log(`Passed ${checks} Edge Function security checks using isolated mocks.`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
