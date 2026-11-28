// Test the production UI with isolated catalog/session fixtures and no live writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../frontend/node_modules/typescript');
const { chromium } = require('../node_modules/playwright');

const build = path.resolve(__dirname, '../frontend/dist');
const origin = 'https://mobile-audit.local';
const catalog = {};
const source = fs.readFileSync(path.join(__dirname, '../frontend/src/services/mockData.ts'), 'utf8');
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText, {
  exports: catalog,
  require: name => {
    assert.ok(['./generatedTracks.json', './tonyVideos.json'].includes(name));
    return require(path.join(__dirname, '../frontend/src/services', name));
  },
});
const now = new Date().toISOString();
const profile = { id: '00000000-0000-4000-8000-000000000001', email: 'admin@example.invalid', name: 'Mobile layout administrator', role: 'ADMIN', createdAt: now, subscriptions: [], purchases: [] };
const user = { id: profile.id, email: profile.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: now };
const accessToken = ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url'), 'layout-fixture'].join('.');
const session = { access_token: accessToken, refresh_token: 'layout-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const tables = {
  Track: catalog.MOCK_TRACKS,
  Album: catalog.MOCK_ALBUMS.map(album => ({ ...album, tracks: catalog.MOCK_TRACKS.filter(track => track.albumId === album.id) })),
  Video: catalog.MOCK_VIDEOS || [],
  User: [profile], Subscription: [], Purchase: [], PaymentTransaction: [], Booking: [], SiteSetting: [],
};

async function installRoutes(context) {
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (value, headers = {}) => route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(value) });
    if (url.origin === origin) {
      let file = path.join(build, decodeURIComponent(url.pathname));
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        if (path.extname(url.pathname)) return route.fulfill({ status: 404 });
        file = path.join(build, 'index.html');
      }
      const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg' };
      return route.fulfill({ path: file, contentType: types[path.extname(file)] || 'application/octet-stream' });
    }
    if (url.hostname === 'fonts.googleapis.com') return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    if (url.pathname.startsWith('/auth/v1/token')) return json(session);
    if (url.pathname.startsWith('/auth/v1/user')) return json(user);
    if (url.pathname.startsWith('/auth/v1/logout')) return json({});
    if (url.pathname.startsWith('/rest/v1/')) {
      const table = url.pathname.slice('/rest/v1/'.length);
      if (table === 'rpc/is_admin') return json(true);
      assert.ok(['GET', 'HEAD'].includes(request.method()), 'Responsive checks must never mutate data');
      let rows = (tables[table] || []).filter(row => [...url.searchParams].every(([key, value]) => !value.startsWith('eq.') || key.includes('.') || String(row[key]) === value.slice(3)));
      const limit = Number(url.searchParams.get('limit'));
      if (limit) rows = rows.slice(0, limit);
      const headers = { 'content-range': `0-${Math.max(0, rows.length - 1)}/${rows.length}` };
      if (request.method() === 'HEAD') return route.fulfill({ status: 200, headers });
      return json(request.headers().accept?.includes('application/vnd.pgrst.object+json') ? rows[0] || null : rows, headers);
    }
    if (url.pathname.endsWith('/payments/config')) return json({ paymentsPaused: true, gateways: {}, pricing: {} });
    return route.abort();
  });
}

async function inspect(page, label) {
  await page.locator('main').waitFor();
  await page.waitForTimeout(120);
  const layout = await page.evaluate(async () => {
    const main = document.querySelector('main');
    main.scrollTop = main.scrollHeight;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const dock = document.querySelector('[aria-label="Mobile playback and navigation"]');
    const mobile = innerWidth < 768;
    const dockRect = dock.getBoundingClientRect();
    const mainRect = main.getBoundingClientRect();
    const footer = document.querySelector('footer[aria-label="Audio playback controls"]');
    const last = main.lastElementChild?.getBoundingClientRect();
    const headerSearch = document.querySelector('header input');
    const clipped = [...document.querySelectorAll('a,button,input,select,textarea')].filter(element => {
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight) return false;
      if (rect.right <= innerWidth + 1 && rect.left >= -1) return false;
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (['auto', 'scroll'].includes(getComputedStyle(parent).overflowX) && parent.scrollWidth > parent.clientWidth) return false;
      }
      return true;
    }).map(element => ({ tag: element.tagName, text: (element.getAttribute('aria-label') || element.textContent || element.getAttribute('placeholder') || '').trim().slice(0, 60) }));
    return {
      mobile, width: innerWidth, height: innerHeight,
      documentWidth: document.documentElement.scrollWidth, contentWidth: main.scrollWidth, contentViewport: main.clientWidth,
      mainBottom: mainRect.bottom, mainHeight: mainRect.height,
      dockTop: dockRect.top, dockBottom: dockRect.bottom,
      contentBottom: last?.bottom, controlsTop: mobile ? dockRect.top : footer?.getBoundingClientRect().top,
      searchWidth: headerSearch?.getBoundingClientRect().width, clipped,
    };
  });
  assert.ok(layout.documentWidth <= layout.width + 1, `${label} document overflows ${JSON.stringify(layout)}`);
  assert.ok(layout.contentWidth <= layout.contentViewport + 1, `${label} content overflows ${JSON.stringify(layout)}`);
  assert.ok(!layout.clipped.length, `${label} clipped controls ${JSON.stringify(layout.clipped)}`);
  assert.ok(layout.mainHeight >= 100, `${label} content viewport is too short ${JSON.stringify(layout)}`);
  if (layout.mobile) {
    assert.ok(layout.mainBottom <= layout.dockTop + 1, `${label} content runs behind player ${JSON.stringify(layout)}`);
    assert.ok(Math.abs(layout.dockBottom - layout.height) <= 1, `${label} dock leaves viewport ${JSON.stringify(layout)}`);
    assert.ok(layout.searchWidth >= 72, `${label} search field is too narrow ${JSON.stringify(layout)}`);
  }
  if (layout.contentBottom && layout.controlsTop) assert.ok(layout.contentBottom <= layout.controlsTop - 4, `${label} page ending is obscured ${JSON.stringify(layout)}`);
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  let checks = 0;
  const failures = [];
  const routes = ['/', '/music', '/tracks', '/albums', `/albums/${catalog.MOCK_ALBUMS[0].slug}`, '/videos', '/library', '/membership', '/bookings', '/about', '/auth'];
  const sizes = [[320, 568], [360, 700], [393, 760], [412, 915], [430, 932], [740, 360], [915, 412], [768, 1024], [1440, 900]];
  try {
    for (const [width, height] of sizes) {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: width <= 430 ? 'dark' : 'light', serviceWorkers: 'block' });
      await installRoutes(context);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      for (const route of routes) {
        const label = `${width}x${height} ${route}`;
        try {
          await page.goto(origin + route, { waitUntil: 'domcontentloaded' });
          await inspect(page, label);
          assert.deepEqual(errors, [], `${label} browser errors`);
          checks++;
        } catch (error) { failures.push(error.message); }
      }
      if (width === 360) {
        await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
        await inspect(page, '360px home screenshot');
        await page.screenshot({ path: path.join(build, '../node_modules/.tmp/mobile-home-360.png'), fullPage: false });
        await page.setViewportSize({ width: 360, height: 500 });
        await inspect(page, '360px shortened browser viewport'); checks++;
        await page.locator('[aria-label="Mobile playback and navigation"] nav').evaluate(nav => { nav.style.paddingBottom = '34px'; });
        await inspect(page, '360px safe-area padding'); checks++;
        await page.setViewportSize({ width, height });
        await page.getByRole('button', { name: 'Open now playing' }).click();
        const fullscreen = page.getByTestId('fullscreen-player-modal');
        await fullscreen.waitFor();
        const bounds = await fullscreen.boundingBox();
        assert.ok(bounds.width <= width + 1 && bounds.height <= height + 1, 'Fullscreen player must fit the viewport'); checks++;
        await fullscreen.getByTitle('Next', { exact: true }).click();
        await fullscreen.getByTitle('Up Next / Queue', { exact: true }).click();
        const clearHistory = fullscreen.getByRole('button', { name: 'Clear History', exact: true });
        await clearHistory.waitFor({ state: 'visible' });
        const storedHistory = await page.evaluate(() => JSON.parse(localStorage.getItem('tony_music_history') || '[]'));
        assert.equal(storedHistory.length, 1, 'History must contain only the previously played song'); checks++;
        await clearHistory.click();
        await clearHistory.waitFor({ state: 'hidden' });
        const clearedHistory = await page.evaluate(() => JSON.parse(localStorage.getItem('tony_music_history') || '[]'));
        assert.deepEqual(clearedHistory, [], 'Clear history must clear persisted and displayed history'); checks++;
        await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
        for (const route of ['/', '/music', '/albums', '/membership', '/auth']) {
          await page.goto(origin + route, { waitUntil: 'domcontentloaded' });
          await page.addStyleTag({ content: 'html { font-size: 20px !important; }' });
          try { await inspect(page, `360px enlarged text ${route}`); checks++; }
          catch (error) { failures.push(error.message); }
        }
      }
      await context.addInitScript(value => localStorage.setItem('tony_prakash_auth_session', JSON.stringify(value)), session);
      for (const route of ['/account', '/admin']) {
        try {
          await page.goto(origin + route, { waitUntil: 'domcontentloaded' });
          await page.waitForTimeout(350);
          await inspect(page, `${width}x${height} ${route}`);
          checks++;
        } catch (error) { failures.push(error.message); }
      }
      await context.close();
      console.log(`Checked ${width}x${height}, ${failures.length} cumulative layout failures.`);
    }
  } finally { await browser.close(); }
  console.log(`Passed ${checks} responsive route/viewport checks.`);
  for (const failure of failures) console.error(failure);
  if (failures.length) process.exitCode = 1;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
