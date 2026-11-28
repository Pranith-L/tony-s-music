const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../frontend/node_modules/typescript');

function loadRoutes(file, modules) {
  const routes = new Map();
  const router = {};
  for (const method of ['get', 'post', 'put', 'delete', 'patch']) {
    router[method] = (paths, ...handlers) => {
      for (const route of Array.isArray(paths) ? paths : [paths]) routes.set(`${method} ${route}`, handlers);
    };
  }
  modules.express = { Router: () => router };
  const source = fs.readFileSync(path.join(__dirname, '../backend/src/routes', file), 'utf8');
  const javascript = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  vm.runInNewContext(javascript, {
    exports: {}, process: { env: { GOOGLE_CLIENT_ID: 'audit-google-client' } }, Buffer,
    console: { log() {}, warn() {}, error() {} },
    require: name => {
      if (!(name in modules)) throw new Error(`Unexpected import ${name}`);
      return modules[name];
    },
  });
  return routes;
}

function response() {
  return { statusCode: 200, headersSent: false, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; this.headersSent = true; return this; },
    cookie() {},
  };
}

async function main() {
  let checks = 0;
  let identityReads = 0;
  const authenticateUser = () => {};
  const auth = loadRoutes('auth.routes.ts', {
    bcryptjs: {},
    'google-auth-library': { OAuth2Client: class { async verifyIdToken() { throw new Error('Forged Google token'); } } },
    '../prisma.js': { prisma: {} },
    '../middleware/auth.js': { authenticateUser, generateToken: () => 'audit-token' },
    '../passport.js': {},
    '../db.js': { findOrCreateGoogleUser: async () => { identityReads++; }, createLocalUser() {} },
  });
  for (const body of [{ userInfo: { email: 'admin@example.invalid' } }, { credential: 'forged.jwt.signature' }]) {
    const res = response();
    await auth.get('post /google').at(-1)({ body }, res);
    assert.equal(res.statusCode, 401);
    assert.equal(identityReads, 0); checks++;
  }

  let records = 0;
  let fulfillments = 0;
  let failFulfillment = false;
  let verifiedSignature = true;
  const transaction = { orderId: 'audit-order', userId: 'buyer', gateway: 'CASHFREE', gatewayOrderId: 'cf-order', amountPaise: 29900, status: 'PENDING' };
  const payments = loadRoutes('payment.routes.ts', {
    crypto: require('node:crypto'),
    '../middleware/auth.js': { authenticateUser },
    '../prisma.js': { prisma: {
      paymentTransaction: { findUnique: async () => transaction },
      webhookEvent: { findUnique: async () => null, upsert: async () => { records++; } },
    } },
    '../services/cashfree.service.js': { cashfreeService: { verifyWebhookSignature: () => verifiedSignature } },
    '../services/instamojo.service.js': { instamojoService: { verifyWebhookMac: () => false } },
    '../services/fulfillment.service.js': { fulfillmentService: {
      fulfillOrder: async () => { fulfillments++; if (failFulfillment) throw new Error('Simulated database failure'); return { success: true }; },
      failOrder: async () => {},
    } },
  });
  for (const route of ['post /verify-unified-payment', 'get /order/:orderId']) {
    assert.equal(payments.get(route)[0], authenticateUser);
    const res = response();
    await payments.get(route).at(-1)({ body: { orderId: 'audit-order' }, params: { orderId: 'audit-order' }, user: { id: 'another-user', role: 'USER' } }, res);
    assert.equal(res.statusCode, 404); checks++;
  }
  const webhook = payments.get('post /cashfree-webhook').at(-1);
  function notification(amount = 299) {
    return { headers: {}, body: { type: 'PAYMENT_SUCCESS_WEBHOOK', data: {
      order: { order_id: 'audit-order', cf_order_id: 'cf-order', order_amount: 299, order_currency: 'INR' },
      payment: { cf_payment_id: 'verified-id', payment_status: 'SUCCESS', payment_amount: amount },
    } } };
  }
  let res = response();
  verifiedSignature = false;
  await webhook(notification(), res);
  assert.equal(res.statusCode, 400);
  assert.equal(fulfillments, 0); checks++;
  verifiedSignature = true;
  res = response();
  await webhook(notification(1), res);
  assert.equal(res.statusCode, 400);
  assert.equal(fulfillments, 0); checks++;
  failFulfillment = true;
  res = response();
  await webhook(notification(), res);
  assert.equal(res.statusCode, 500);
  assert.equal(records, 0); checks++;
  failFulfillment = false;
  res = response();
  await webhook(notification(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(records, 1); checks++;
  for (const route of ['create-order', 'create-subscription', 'verify-payment', 'verify-order', 'verify-subscription']) {
    res = response();
    await payments.get(`post /${route}`).at(-1)({}, res);
    assert.equal(res.statusCode, 410); checks++;
  }
  console.log(`Passed ${checks} backend route security checks using isolated mocks.`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
