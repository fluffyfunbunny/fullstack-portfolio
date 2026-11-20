const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
let chromium;
try { ({ chromium } = require('playwright-core')); }
catch { ({ chromium } = require('../portfolio-next/qa/node_modules/playwright-core')); }
const source = path.resolve(process.argv[2] || path.join(__dirname, '../..'));
const phase = process.argv[3] || 'before';
let axePath;
try { axePath = require.resolve('axe-core/axe.min.js'); }
catch { axePath = path.join(__dirname, 'tools/node_modules/axe-core/axe.min.js'); }
const axe = fs.readFileSync(axePath, 'utf8');
const names = ['mini-crm', 'booking', 'ecommerce-catalog', 'Project4_Chat', 'Project5_AdminPanel'];
const servers = [];
const report = { phase, source, checks: [], errors: [], accessibility: [] };
const output = path.join(__dirname, 'evidence', phase);
fs.mkdirSync(output, { recursive: true });
async function serve() {
  for (const [i, name] of names.entries()) {
    const mod = require(path.join(source, name, 'server.js'));
    const instance = (mod.createApp || mod.createServer)({ dbPath: ':memory:' });
    const server = instance.server || require('node:http').createServer(instance.app);
    await new Promise(resolve => server.listen(4211 + i, '127.0.0.1', resolve));
    servers.push({ ...instance, server });
  }
}
async function check(page, name, shot = true) {
  await page.evaluate(axe);
  const result = await page.evaluate(async () => {
    const r = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } });
    return r.violations.map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.map(n => ({ target: n.target, summary: n.failureSummary })) }));
  });
  report.accessibility.push({ name, violations: result });
  if (shot) await page.screenshot({ path: path.join(output, name + '.png'), fullPage: true });
  for (const width of [320, 375, 768, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    const layout = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
    report.checks.push({ name, width, overflow: layout.scroll > layout.client, ...layout });
    if(width === 375 && shot) await page.screenshot({path:path.join(output,name+'-mobile.png'),fullPage:true});
  }
}
(async () => {
  await serve();
  const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    for (const [i, name] of names.entries()) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU', timezoneId: 'Europe/Moscow' });
      const page = await context.newPage();
      page.on('pageerror', e => report.errors.push({ name, error: e.message }));
      await page.goto('http://127.0.0.1:' + (4211 + i), { waitUntil: i === 3 ? 'domcontentloaded' : 'networkidle' });
      await check(page, name + '-entry');
      if (i === 0) {
        await page.locator('#demo-fill').click(); await page.locator('#auth-submit').click(); await page.locator('#workspace:not([hidden])').waitFor();
        await check(page, name + '-dashboard');
        await page.locator('#primary-create').click(); await check(page, name + '-dialog');
      } else if (i === 1 || i === 2) {
        if (i === 2) {
          await page.locator('.product button').first().click(); await page.locator('#open-cart').click(); await page.locator('.cart-line').waitFor();
          await check(page, name + '-cart'); await page.locator('#close-cart').click();
        }
        await page.locator('#admin-link').click(); await check(page, name + '-login');
        await page.locator('#login-password').fill('DemoAdmin2026!'); await page.locator('#login-submit').click(); await page.locator('#admin-panel:not([hidden])').waitFor();
        await check(page, name + '-admin'); await page.locator(i === 1 ? '#new-service' : '#new-product').click(); await check(page, name + '-editor');
      } else if (i === 3) {
        await page.locator('#chat-toggle').click(); await check(page, name + '-widget');
        await page.goto('http://127.0.0.1:4214/operator.html'); await check(page, name + '-operator-login');
        await page.locator('#operator-password').fill('DemoAdmin2026!'); await page.locator('#operator-login button').click(); await page.locator('#operator-workspace:not([hidden])').waitFor();
        await check(page, name + '-operator');
      } else {
        await page.locator('#demo-admin').click(); await page.locator('#login-submit').click(); await page.locator('#app-view:not([hidden])').waitFor(); await page.locator('#revenue-chart progress').first().waitFor();
        await check(page, name + '-dashboard'); await page.locator('#users-nav').click(); await page.locator('#users-body tr').first().waitFor(); await check(page, name + '-users');
        await page.locator('#add-user').click(); await check(page, name + '-editor');
      }
      await context.close();
    }
  } finally {
    await browser.close();
    for (const c of servers) { if (c.io) await new Promise(r => c.io.close(r)); else await new Promise(r => c.server.close(r)); c.db.close(); }
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  }
  const summary = { phase, states: report.accessibility.length, violations: report.accessibility.filter(x => x.violations.length), overflow: report.checks.filter(x => x.overflow), errors: report.errors };
  console.log(JSON.stringify(summary, null, 2));
  if(phase !== 'before') { assert.deepEqual(summary.violations,[]); assert.deepEqual(summary.overflow,[]); assert.deepEqual(summary.errors,[]); }
})().catch(e => { console.error(e); process.exitCode = 1; });
