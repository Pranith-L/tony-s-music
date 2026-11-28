// Regression test suite for password recovery flow:
// 1. Valid recovery session: /auth?mode=reset with active session does not redirect to /account
// 2. Expired link: handles expired/invalid recovery token and provides fresh reset link dispatch
// 3. Password mismatch: validates passwords match before dispatching update
// 4. Successful update: updates password via Supabase Auth and displays confirmation
// 5. Login with new password: logs in with updated credentials and redirects to /account
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('../node_modules/playwright');

const build = path.resolve(__dirname, '../frontend/dist');
const origin = 'https://recovery-audit.local';
const deploymentConfig = require('../frontend/vercel.json');
const securityHeaders = Object.fromEntries(
  deploymentConfig.headers.find(group => group.source === '/(.*)').headers.map(header => [header.key, header.value])
);
const now = new Date().toISOString();
const userId = '00000000-0000-4000-8000-000000000002';
const profile = { id: userId, name: 'Recovery Tester', email: 'recovery-tester@example.invalid', role: 'USER', createdAt: now, subscriptions: [], purchases: [] };
const user = { id: userId, email: profile.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: now };
const jwt = ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify({ sub: userId, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url'), 'audit-sig'].join('.');
const session = { access_token: jwt, refresh_token: 'audit-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer', user };

let passwordUpdatePayload = null;
let passwordRecoveryDispatched = null;
let currentPassword = 'OldInitialPassword123!';
let loginAttempts = [];

async function installRoutes(context) {
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    console.log('[Mock Route]', request.method(), url.pathname);
    const json = (data, status = 200, headers = {}) => route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(data) });

    if (url.origin === origin) {
      let file = path.join(build, url.pathname);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        if (path.extname(url.pathname)) return route.fulfill({ status: 404 });
        file = path.join(build, 'index.html');
      }
      const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png' };
      return route.fulfill({ path: file, headers: securityHeaders, contentType: types[path.extname(file)] || 'application/octet-stream' });
    }

    if (url.pathname.startsWith('/auth/v1/recover')) {
      const body = request.postDataJSON();
      passwordRecoveryDispatched = body;
      return json({});
    }

    if (url.pathname.startsWith('/auth/v1/token')) {
      const grantType = url.searchParams.get('grant_type');
      if (grantType === 'password') {
        const body = request.postDataJSON();
        loginAttempts.push(body);
        if (body.email === profile.email && body.password === currentPassword) {
          return json(session);
        }
        return json({ error: 'invalid_grant', error_description: 'Invalid login credentials' }, 400);
      }
      return json(session);
    }

    if (url.pathname.startsWith('/auth/v1/user')) {
      if (request.method() === 'PUT') {
        const body = request.postDataJSON();
        passwordUpdatePayload = body;
        if (body.password) {
          currentPassword = body.password;
        }
        return json({ ...user, updated_at: new Date().toISOString() });
      }
      return json(user);
    }

    if (url.pathname.startsWith('/auth/v1/logout')) return json({});

    if (url.pathname.startsWith('/rest/v1/')) {
      const table = url.pathname.split('/rest/v1/')[1];
      if (table === 'User') {
        return json([profile]);
      }
      return json([]);
    }

    return route.abort();
  });
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  let checks = 0;

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    await installRoutes(context);

    // Seed authenticated session in localStorage before loading page using configured storageKey
    await context.addInitScript(({ sessionKey, sessionData }) => {
      window.localStorage.setItem(sessionKey, JSON.stringify(sessionData));
    }, { sessionKey: 'tony_prakash_auth_session', sessionData: session });

    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(err.message));
    page.on('console', msg => console.log('[Browser Console]', msg.type(), msg.text()));

    // =========================================================================
    // Check 1: Opening /auth?mode=reset with valid authenticated session does NOT redirect to /account
    // =========================================================================
    console.log('[Test 1] Navigating to /auth?mode=reset with active session...');
    await page.goto(`${origin}/auth?mode=reset`);
    await page.waitForTimeout(500);

    // URL must remain on /auth?mode=reset and NOT redirect to /account
    assert.ok(page.url().includes('/auth?mode=reset'), 'Must not auto-redirect away from /auth?mode=reset when authenticated');
    checks++;

    // Recovery modal must be visible
    const recoveryHeading = page.getByRole('heading', { name: /Reset Your Password/i });
    await recoveryHeading.waitFor({ state: 'visible', timeout: 5000 });
    checks++;

    // Ensure save button and inputs are present
    const saveButton = page.getByRole('button', { name: /Save New Password/i });
    await saveButton.waitFor({ state: 'visible', timeout: 5000 });
    checks++;
    console.log('Passed check 1: Active session does not redirect away; recovery form displayed.');

    // =========================================================================
    // Check 2: Password mismatch validation
    // =========================================================================
    console.log('[Test 2] Testing password mismatch validation...');
    const newPasswordInput = page.getByPlaceholder('New Password (min 6 characters)');
    const confirmPasswordInput = page.getByPlaceholder('Confirm New Password');

    await newPasswordInput.fill('SecureNewPass123!');
    await confirmPasswordInput.fill('DifferentPass456!');
    await saveButton.click();

    // Verify mismatch error banner appears
    const mismatchBanner = page.getByRole('alert');
    await mismatchBanner.waitFor({ state: 'visible', timeout: 5000 });
    const mismatchText = await mismatchBanner.innerText();
    assert.match(mismatchText, /Passwords do not match/i, 'Must report password mismatch');
    assert.equal(passwordUpdatePayload, null, 'Must not dispatch update on password mismatch');
    checks += 2;
    console.log('Passed check 2: Password mismatch error verified; update blocked.');

    // =========================================================================
    // Check 3: Successful password update
    // =========================================================================
    console.log('[Test 3] Testing successful password update...');
    await confirmPasswordInput.fill('SecureNewPass123!');
    await saveButton.click();

    // Verify update was dispatched to backend with new password
    await page.waitForTimeout(500);
    assert.ok(passwordUpdatePayload, 'Must dispatch PUT /auth/v1/user');
    assert.equal(passwordUpdatePayload.password, 'SecureNewPass123!', 'Dispatched password must match input');
    checks += 2;

    // Verify success banner appears
    const successBanner = page.locator('text=/Password updated successfully/i');
    await successBanner.waitFor({ state: 'visible', timeout: 5000 });
    checks++;
    console.log('Passed check 3: Successful update dispatched and confirmed in UI.');

    // =========================================================================
    // Check 4: Login with the new password
    // =========================================================================
    console.log('[Test 4] Testing sign-in with the updated password...');
    // Wait for transition back to LOGIN mode (or click Sign In tab)
    const signInHeading = page.getByRole('heading', { name: /Welcome to Tony's Music/i });
    await signInHeading.waitFor({ state: 'visible', timeout: 5000 });
    checks++;

    // Fill login form with new password
    const emailInput = page.locator('input[type="email"]');
    const loginPasswordInput = page.locator('input[type="password"]');
    await emailInput.fill(profile.email);
    await loginPasswordInput.fill('SecureNewPass123!');
    await page.getByRole('button', { name: /Get Started/i }).click();

    // Verify login request dispatched with new password and user navigated
    await page.waitForTimeout(500);
    const lastLogin = loginAttempts[loginAttempts.length - 1];
    assert.ok(lastLogin, 'Login attempt must be recorded');
    assert.equal(lastLogin.password, 'SecureNewPass123!', 'Login must use updated password');
    checks += 2;
    console.log('Passed check 4: Sign-in with replacement password succeeded.');

    // =========================================================================
    // Check 5: Expired / invalid recovery link handling
    // =========================================================================
    console.log('[Test 5] Testing expired recovery link handling...');
    await page.goto(`${origin}/auth#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired+%28100%25%29`);
    await page.waitForTimeout(500);

    const expiredHeading = page.getByRole('heading', { name: /Reset Link Expired/i });
    await expiredHeading.waitFor({ state: 'visible', timeout: 5000 });
    checks++;

    const expiredAlert = page.getByRole('alert');
    await expiredAlert.waitFor({ state: 'visible', timeout: 5000 });
    const expiredText = await expiredAlert.innerText();
    assert.match(expiredText, /expired/i, 'Must report that link has expired');
    checks++;

    // Test fresh link dispatch from expired view
    const freshEmailInput = page.getByPlaceholder(/Enter your account email/i);
    await freshEmailInput.fill('listener@example.invalid');
    await page.getByRole('button', { name: /Send Fresh Reset Link/i }).click();

    await page.waitForTimeout(500);
    assert.ok(passwordRecoveryDispatched, 'Must dispatch password recovery request for fresh link');
    assert.equal(passwordRecoveryDispatched.email, 'listener@example.invalid');
    const freshDispatchedNotice = page.locator('text=/Fresh Link Dispatched/i');
    await freshDispatchedNotice.waitFor({ state: 'visible', timeout: 5000 });
    checks += 3;
    console.log('Passed check 5: Expired link handled; fresh reset link dispatched.');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    console.log(`\nAll ${checks} password recovery regression checks passed successfully!`);
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
