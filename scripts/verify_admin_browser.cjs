// Exercise the production bundle with an isolated, in-memory Supabase API.
// Run the rolled-back database checks separately to verify actual RLS enforcement.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('../node_modules/playwright');

const build = path.resolve(__dirname, '../frontend/dist');
const origin = 'https://admin-audit.local';
const deploymentConfig = require('../frontend/vercel.json');
const securityHeaders = Object.fromEntries(deploymentConfig.headers.find(group => group.source === '/(.*)').headers.map(header => [header.key, header.value]));
const now = new Date().toISOString();
const userId = '00000000-0000-4000-8000-000000000001';
const profile = { id: userId, name: 'Audit admin', email: 'admin@example.invalid', role: 'ADMIN', createdAt: now, subscriptions: [], purchases: [] };
const user = { id: userId, email: profile.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: now };
const jwt = ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify({ sub: userId, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url'), 'audit-signature'].join('.');
const session = { access_token: jwt, refresh_token: 'audit-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer', user };
const tables = {
  User: [profile],
  Track: [{ id: 'song-1', slug: 'draft-song', titleTelugu: 'Draft Telugu', titleEnglish: 'Draft song', audioUrl: 'https://example.invalid/audio.mp3', duration: '5:30', category: 'Worship', status: 'DRAFT', orderIndex: 0, createdAt: now, updatedAt: now, downloadPricePaise: 9900 }],
  Album: [], Video: [], Booking: [], Purchase: [], Subscription: [], PaymentTransaction: [], SiteSetting: [],
};
const writes = [];
let albumFailure = false;
let checks = 0;

async function installRoutes(context) {
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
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
    if (url.pathname.startsWith('/auth/v1/token')) return json(session);
    if (url.pathname.startsWith('/auth/v1/user')) return json(user);
    if (url.pathname.startsWith('/auth/v1/logout')) return json({});
    if (!url.pathname.startsWith('/rest/v1/')) return route.abort();
    const table = url.pathname.split('/rest/v1/')[1];
    if (table === 'rpc/is_admin') return json(profile.role === 'ADMIN');
    if (table === 'rpc/admin_save_settings') {
      writes.push({ table, method: request.method(), input: request.postDataJSON() });
      return json(null);
    }
    if (table === 'Album' && albumFailure) return json({ message: 'Simulated album load failure' }, 503);
    if (!(table in tables)) return json([]);
    const matches = row => [...url.searchParams].every(([key, value]) => key.includes('.') || !value.startsWith('eq.') || String(row[key]) === value.slice(3));
    let rows = tables[table].filter(matches);
    const method = request.method();
    if (method === 'POST') {
      const input = request.postDataJSON();
      tables[table].push(input);
      rows = [input];
      writes.push({ table, method, input });
    } else if (method === 'PATCH') {
      const input = request.postDataJSON();
      rows.forEach(row => Object.assign(row, input));
      writes.push({ table, method, input });
    } else if (method === 'DELETE') {
      tables[table] = tables[table].filter(row => !matches(row));
      writes.push({ table, method });
    }
    if (method === 'HEAD') return route.fulfill({ status: 200, headers: { 'content-range': `0-${Math.max(0, rows.length - 1)}/${rows.length}` } });
    const single = request.headers().accept?.includes('application/vnd.pgrst.object+json');
    return json(single ? rows[0] || null : rows, 200, { 'content-range': `0-${Math.max(0, rows.length - 1)}/${rows.length}` });
  });
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
    await installRoutes(context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    await page.goto(`${origin}/auth?redirect=/admin`);
    await page.locator('input[type="email"]').fill(profile.email);
    await page.locator('input[type="password"]').fill('audit-password');
    await page.locator('button[type="submit"]').click();
    await page.getByRole('heading', { name: 'Tony Prakash Official Control Centre' }).waitFor();
    checks++;
    await page.getByRole('button', { name: /Music Tracks/ }).click();
    await page.getByRole('cell', { name: 'Draft song', exact: true }).waitFor(); checks++;
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByLabel('English title').fill('Edited song');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('cell', { name: 'Edited song', exact: true }).waitFor(); checks++;

    await page.getByRole('button', { name: /Albums \(/ }).click();
    await page.getByRole('button', { name: 'Add album', exact: true }).click();
    await page.getByLabel('Telugu title').fill('Audit Telugu album');
    await page.getByLabel('English title').fill('Audit album');
    await page.getByLabel('Cover image URL').fill('/covers/album_neetho.jpg');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'Edit album', exact: true }).waitFor();
    assert.ok(tables.Album[0].id && tables.Album[0].slug && tables.Album[0].updatedAt); checks++;
    await page.getByRole('button', { name: 'Edit album', exact: true }).click();
    await page.getByLabel('English title').fill('Updated album');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Updated album', { exact: false }).first().waitFor(); checks++;
    await page.getByRole('button', { name: 'Delete album', exact: true }).click();
    await page.getByRole('button', { name: 'Edit album', exact: true }).waitFor({ state: 'detached' });
    assert.equal(tables.Album.length, 0); checks++;

    await page.getByRole('button', { name: /Videos \(/ }).click();
    await page.getByRole('button', { name: 'Add video', exact: true }).click();
    await page.getByLabel('Video title').fill('Audit worship video');
    await page.getByLabel('YouTube video ID or URL').fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'Edit video', exact: true }).waitFor();
    assert.equal(tables.Video[0].youtubeId, 'dQw4w9WgXcQ'); checks++;
    await page.getByRole('button', { name: 'Edit video', exact: true }).click();
    await page.getByLabel('Video title').fill('Updated worship video');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Updated worship video', { exact: true }).waitFor(); checks++;
    await page.getByRole('button', { name: 'Delete video', exact: true }).click();
    await page.getByRole('button', { name: 'Edit video', exact: true }).waitFor({ state: 'detached' }); checks++;

    await page.getByRole('button', { name: /Music Tracks/ }).click();
    await page.getByRole('button', { name: 'Add New Track', exact: true }).click();
    await page.getByLabel('Telugu title').fill('New Telugu song');
    await page.getByLabel('English title').fill('New song');
    await page.getByLabel('Audio URL').fill('https://example.invalid/new.mp3');
    await page.getByLabel('Visibility').selectOption('PUBLISHED');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('cell', { name: 'New song', exact: true }).waitFor(); checks++;
    await page.getByRole('row').filter({ hasText: 'New song' }).getByRole('button', { name: 'Delete track' }).click();
    await page.getByRole('cell', { name: 'New song', exact: true }).waitFor({ state: 'detached' }); checks++;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Add New Track', exact: true }).click();
    await page.getByLabel('English title').waitFor();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click(); checks++;
    await page.getByRole('button', { name: /Event Bookings/ }).click();
    const downloadEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export to CSV' }).click();
    const download = await downloadEvent;
    assert.equal(download.suggestedFilename(), 'tony_prakash_bookings.csv'); checks++;
    await page.getByRole('button', { name: 'Site Settings', exact: true }).click();
    await page.locator('input[type="text"]').last().fill('919440100000');
    await page.getByRole('button', { name: 'Save All Settings', exact: true }).click();
    await page.getByText('Settings updated successfully!', { exact: true }).waitFor();
    assert.ok(writes.some(write => write.table === 'rpc/admin_save_settings' && write.input.p_settings.whatsapp_number === '919440100000')); checks++;
    albumFailure = true;
    await page.getByRole('button', { name: 'Refresh Data', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Simulated album load failure' }).waitFor(); checks++;
    assert.deepEqual(errors, []); checks++;
    await context.close();

    profile.role = 'USER';
    albumFailure = false;
    const listenerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await installRoutes(listenerContext);
    await listenerContext.addInitScript(value => localStorage.setItem('tony_prakash_auth_session', JSON.stringify(value)), session);
    const listenerPage = await listenerContext.newPage();
    await listenerPage.goto(`${origin}/admin`);
    await listenerPage.waitForURL('**/account'); checks++;
    assert.equal(await listenerPage.getByRole('heading', { name: 'Tony Prakash Official Control Centre' }).count(), 0); checks++;
    await listenerPage.goto(`${origin}/music`);
    await listenerPage.getByRole('heading', { name: 'No songs found', exact: true }).waitFor(); checks++;
    await listenerPage.goto(`${origin}/videos`);
    await listenerPage.getByText('No matching videos found in this category.', { exact: true }).waitFor(); checks++;
    await listenerPage.goto(`${origin}/albums/deleted-album`);
    await listenerPage.getByRole('heading', { name: 'Album Not Found', exact: true }).waitFor(); checks++;
    await listenerContext.close();
    assert.ok(writes.some(write => write.table === 'Track' && write.method === 'PATCH'));
    console.log(`Passed ${checks} browser checks covering login, draft visibility, song/album/video changes, explicit errors, and listener access.`);
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
