const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
let chromium;
try { ({ chromium } = require('playwright-core')); }
catch { ({ chromium } = require('../portfolio-next/qa/node_modules/playwright-core')); }
const root = path.resolve(process.argv[2] || path.join(__dirname, '../..'));
const out = path.join(__dirname, 'evidence', 'flows');
fs.mkdirSync(out, { recursive: true });
const servers = [], results = [], errors = [];
const names = ['mini-crm', 'booking', 'ecommerce-catalog', 'Project4_Chat', 'Project5_AdminPanel'];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const date = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
async function shot(page, name) { await page.screenshot({ path: path.join(out, name + '.png'), fullPage: true }); }
async function focus(page, id) { assert.equal(await page.evaluate(() => document.activeElement.id), id); }
async function newPage(browser, port) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU', timezoneId: 'Europe/Moscow' });
  const page = await context.newPage(); page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + port, { waitUntil: 'domcontentloaded' });
  return page;
}
(async () => {
  for (const [i,name] of names.entries()) {
    const mod = require(path.join(root, name, 'server.js'));
    const c = (mod.createApp || mod.createServer)({ dbPath: ':memory:' });
    const server = c.server || require('node:http').createServer(c.app);
    await new Promise(resolve => server.listen(4311 + i, '127.0.0.1', resolve)); servers.push({ ...c, server });
  }
  const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const crm = await newPage(browser,4311);
    await crm.locator('#auth-title').waitFor();
    // Skip link works on the signed-out screen, not a hidden workspace.
    await crm.locator('.skip-link').focus(); await crm.keyboard.press('Enter');
    assert.equal(await crm.evaluate(() => document.activeElement.getAttribute('role')),'main');
    await crm.locator('#demo-fill').click(); await crm.locator('#auth-submit').focus(); await crm.keyboard.press('Enter');
    await crm.locator('#workspace:not([hidden])').waitFor(); await crm.locator('#recent-orders .recent-row').first().waitFor(); await focus(crm,'page-title');
    await crm.locator('[data-view="clients"]').focus(); await crm.keyboard.press('Enter'); await focus(crm,'page-title');
    await crm.locator('#primary-create').focus(); await crm.keyboard.press('Enter');
    await focus(crm,'client-name'); assert.equal(await crm.locator('#editor').getAttribute('aria-labelledby'),'editor-title');
    await crm.keyboard.press('Escape'); await focus(crm,'primary-create');
    await crm.locator('#primary-create').click(); await crm.locator('#client-name').fill('Тестовый клиент'); await crm.locator('#client-email').fill('qa@example.test'); await crm.locator('#save-editor').click();
    await crm.locator('#editor').waitFor({state:'hidden'}); await crm.waitForFunction(()=>document.getElementById('clients-grid').textContent.includes('Тестовый клиент'));
    await crm.setViewportSize({width:320,height:900}); assert.equal(await crm.locator('#logout').isVisible(),true);
    results.push('CRM: keyboard sign in, skip link, route focus, dialog Escape/return, client CRUD and mobile logout');
    await crm.locator('[data-view="dashboard"]').click(); await shot(crm,'crm-mobile');
    // A delayed old order response must not overwrite the current filter.
    await crm.setViewportSize({width:1440,height:1000}); await crm.locator('[data-view="orders"]').click();
    await crm.route('**/api/orders?status=*',async route=>{ const response=await route.fetch(); if(route.request().url().endsWith('active'))await wait(250); await route.fulfill({response}); });
    await crm.locator('#orders-status').selectOption('active'); await crm.locator('#orders-status').selectOption('completed');
    await crm.waitForFunction(()=>document.querySelectorAll('#orders-body tr').length===2); await wait(350);
    assert.equal(await crm.locator('#orders-body .badge.active').count(),0); await crm.unroute('**/api/orders?status=*');
    results.push('CRM: out-of-order status responses preserve latest filter');

    const booking=await newPage(browser,4312); await booking.locator('.slot').first().waitFor();
    await booking.route('**/api/availability?*',async route=>{const requested=new URL(route.request().url()).searchParams.get('date');await wait(requested===date(8)?250:30);await route.fulfill({json:{slots:[{time:requested===date(8)?'09:00':'15:00',available:true}]}});});
    await booking.locator('#date').fill(date(8)); await booking.locator('#date').fill(date(9));
    await booking.waitForFunction(()=>document.querySelector('#slots button')?.textContent==='15:00'); await wait(300);
    assert.equal(await booking.locator('#slots').textContent(),'15:00'); await booking.unroute('**/api/availability?*');
    results.push('Booking: delayed stale availability cannot replace chosen date');
    await booking.locator('#date').fill(date(10)); await booking.locator('.slot:not([disabled])').first().waitFor(); await booking.locator('.slot:not([disabled])').first().click();
    await booking.locator('#name').fill('Учебная запись'); await booking.locator('#phone').fill('+7 000 000-00-00'); await booking.locator('#email').fill('booking@example.test'); await booking.locator('#book-submit').click();
    await booking.locator('#success-dialog[open]').waitFor(); assert.match(await booking.locator('#success-message').textContent(),/Номер/); await booking.keyboard.press('Escape');
    await booking.locator('#contact-name').fill('Тест'); await booking.locator('#contact-email').fill('contact@example.test'); await booking.locator('#contact-message').fill('Учебное обращение'); await booking.locator('#contact-form button').click(); await booking.waitForFunction(()=>document.getElementById('contact-status').textContent.includes('сохранено'));
    results.push('Booking: persisted booking confirmation and contact inquiry');
    await booking.route('**/api/availability?*',route=>route.abort('failed')); await booking.locator('#date').fill(date(11)); await booking.waitForFunction(()=>document.getElementById('slot-status').textContent.includes('Проверьте соединение'));
    await shot(booking,'booking-error'); await booking.unroute('**/api/availability?*');
    results.push('Booking: network failure displays a recovery instruction');

    const catalog=await newPage(browser,4313); await catalog.locator('.product').first().waitFor();
    await catalog.locator('#category').selectOption('2'); await catalog.waitForFunction(()=>document.querySelectorAll('.product').length===1);
    await catalog.locator('.product button').click(); await catalog.reload(); await catalog.waitForFunction(()=>document.getElementById('cart-count').textContent==='1');
    await catalog.locator('#open-cart').click(); await catalog.locator('.cart-line').waitFor();
    await catalog.locator('#checkout-name').fill('Учебная покупка'); await catalog.locator('#checkout-email').fill('catalog@example.test'); await catalog.locator('#checkout-submit').click(); await catalog.waitForFunction(()=>document.getElementById('checkout-result').textContent.includes('сохранена'));
    assert.equal(await catalog.locator('#cart-count').textContent(),'0'); results.push('Catalog: API filter, persistent cart, server checkout and empty cart after success');
    await catalog.keyboard.press('Escape'); await catalog.locator('#search').fill('несуществующий-предмет'); await catalog.waitForFunction(()=>document.getElementById('products').textContent.includes('ничего не найдено'));
    await shot(catalog,'catalog-empty'); results.push('Catalog: empty filter state gives recovery instructions');

    const visitor=await newPage(browser,4314); await visitor.locator('#hero-chat').focus();await visitor.keyboard.press('Enter');await focus(visitor,'visitor-name');await visitor.keyboard.press('Escape');await focus(visitor,'hero-chat');
    await visitor.locator('#chat-toggle').click();await visitor.locator('#visitor-name').fill('Анна · учебный пример');await visitor.locator('#name-form button').click();await visitor.waitForFunction(()=>document.getElementById('connection-status').textContent==='Соединение установлено');await focus(visitor,'message-input');
    await visitor.locator('#message-input').fill('Здравствуйте! Нужен сайт для студии.');await visitor.locator('#send-message').click();await visitor.locator('#chat-log .message').first().waitFor();
    const operator=await newPage(browser,4314);await operator.goto('http://127.0.0.1:4314/operator.html');await operator.locator('#operator-password').fill('DemoAdmin2026!');await operator.locator('#operator-login button').click();await operator.locator('#operator-workspace:not([hidden])').waitFor();await operator.waitForFunction(()=>document.getElementById('operator-connection').textContent==='Соединение установлено');await operator.locator('.conversation-item').first().click();await operator.locator('#operator-log .message').first().waitFor();await focus(operator,'reply-input');
    await operator.locator('#reply-input').fill('Здравствуйте, Анна! Расскажите, какие разделы нужны на сайте.');await operator.locator('#reply-send').click();await visitor.waitForFunction(()=>document.querySelectorAll('#chat-log .message').length===2);
    await shot(visitor,'chat-conversation');await shot(operator,'chat-operator');
    await visitor.reload();await visitor.locator('#chat-toggle').click();await visitor.waitForFunction(()=>document.querySelectorAll('#chat-log .message').length===2);
    await visitor.setViewportSize({width:320,height:700});await visitor.emulateMedia({reducedMotion:'reduce'});assert.ok(await visitor.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await shot(visitor,'chat-mobile');
    await operator.setViewportSize({width:375,height:900});await shot(operator,'chat-operator-mobile');
    results.push('Chat: widget keyboard/Escape, focus return, real two-context exchange, history restore and reduced-motion mobile layout');

    const admin=await newPage(browser,4315);await admin.locator('#demo-admin').click();await admin.locator('#login-submit').click();await admin.locator('#revenue-chart progress').first().waitFor();await admin.locator('#users-nav').click();await admin.locator('#users-body tr').first().waitFor();await focus(admin,'page-title');
    await admin.locator('#add-user').click();await admin.locator('#edit-name').fill('Новый менеджер');await admin.locator('#edit-email').fill('new@example.test');await admin.locator('#edit-password').fill('DemoPass2026!');await admin.locator('#save-user').click();await admin.locator('#user-dialog').waitFor({state:'hidden'});await admin.locator('#user-search').fill('new@example.test');await admin.waitForFunction(()=>document.querySelectorAll('#users-body tr').length===1);assert.match(await admin.locator('#users-body').textContent(),/Новый менеджер/);
    await admin.locator('#users-body button').first().click();await admin.locator('#edit-status').selectOption('blocked');await admin.locator('#save-user').click();await admin.waitForFunction(()=>document.getElementById('users-body').textContent.includes('Заблокирован'));
    results.push('Admin: user creation, search, status edit and accessible route focus');
    await admin.route('**/api/users?*',async route=>{const q=new URL(route.request().url()).searchParams.get('q');const response=await route.fetch();if(q==='new@example.test')await wait(250);await route.fulfill({response});});
    await admin.locator('#user-search').fill('new@example.test');await admin.locator('#user-search').dispatchEvent('input');await wait(300);await admin.locator('#user-search').fill('admin@demo.local');
    await admin.waitForFunction(()=>document.getElementById('users-body').textContent.includes('admin@demo.local'));await wait(350);assert.equal(await admin.locator('#users-body tr').count(),1);assert.match(await admin.locator('#users-body').textContent(),/admin@demo.local/);await admin.unroute('**/api/users?*');
    results.push('Admin: stale search results cannot overwrite latest query');
    assert.equal(await admin.evaluate(()=>Ui.rub(1050)), '10,5\u00a0₽');
    results.push('Shared formatter: displays kopecks instead of rounding accepted prices');
    const manager=await newPage(browser,4315);await manager.locator('#demo-manager').click();await manager.locator('#login-submit').click();await manager.locator('#app-view:not([hidden])').waitFor();assert.equal(await manager.locator('#users-nav').isVisible(),false);assert.equal(await manager.evaluate(async()=>(await fetch('/api/users')).status),403);
    await shot(manager,'admin-manager');await manager.setViewportSize({width:320,height:900});assert.equal(await manager.locator('#logout').isVisible(),true);await manager.setViewportSize({width:375,height:900});await shot(manager,'admin-mobile');results.push('Admin: Manager has no users UI, API returns 403, mobile logout visible');
    // Simulate text resizing (not screenshot scaling): content must remain reachable.
    for(const p of [crm,booking,catalog,visitor,admin]){await p.setViewportSize({width:640,height:900});await p.evaluate(()=>document.documentElement.style.fontSize='200%');assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
    results.push('All five: 200% root text sizing at 640px without document overflow');
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();for(const c of servers){if(c.io)await new Promise(r=>c.io.close(r));else await new Promise(r=>c.server.close(r));c.db.close();}
    fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({source:root,results,errors},null,2));
  }
  console.log(JSON.stringify({results,errors},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
