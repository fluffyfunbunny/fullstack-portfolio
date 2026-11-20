const path=require('node:path');
const root=path.resolve(__dirname,'../..');
const {chromium}=require(root+'/qa/refactor/node_modules/playwright-core');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const mode='after';
(async()=>{
 const crmApp=require(root+'/mini-crm/server.js').createApp({dbPath:':memory:'});
 const chat=require(root+'/Project4_Chat/server.js').createServer({dbPath:':memory:'});
 const server=crmApp.app.listen(4411,'127.0.0.1');await new Promise(r=>chat.server.listen(4414,'127.0.0.1',r));
 const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 const results={mode};
 try{
  const crm=await browser.newPage();await crm.goto('http://127.0.0.1:4411');await crm.locator('#demo-fill').click();await crm.locator('#auth-submit').click();await crm.locator('#workspace:not([hidden])').waitFor();await crm.locator('[data-view="orders"]').click();await crm.locator('#orders-status').selectOption('completed');await crm.waitForFunction(()=>document.querySelectorAll('#orders-body tr').length===2);
  await crm.locator('#orders-body button').first().click();await crm.locator('#save-editor').click();await crm.locator('#editor').waitFor({state:'hidden'});await crm.waitForFunction(()=>document.getElementById('toast').textContent.includes('сохранены'));
  results.crmFilter={selected:await crm.locator('#orders-status').inputValue(),shown:await crm.locator('#orders-body tr').count(),otherStatuses:await crm.locator('#orders-body .badge:not(.completed)').count()};
  const c1=await browser.newContext(),p1=await c1.newPage();await p1.goto('http://127.0.0.1:4414');await p1.locator('#chat-toggle').click();await p1.locator('#visitor-name').fill('Посетитель А');await p1.locator('#name-form button').click();await p1.locator('#conversation-view:not([hidden])').waitFor();
  const c2=await browser.newContext(),p2=await c2.newPage();await p2.goto('http://127.0.0.1:4414');await p2.locator('#chat-toggle').click();await p2.locator('#visitor-name').fill('Посетитель Б');await p2.locator('#name-form button').click();await p2.locator('#conversation-view:not([hidden])').waitFor();
  const operator=await browser.newPage();await operator.goto('http://127.0.0.1:4414/operator.html');await operator.locator('#operator-password').fill('DemoAdmin2026!');await operator.locator('#operator-login button').click();await operator.locator('#operator-workspace:not([hidden])').waitFor();await operator.waitForFunction(()=>document.getElementById('operator-connection').textContent==='Соединение установлено');
  const roomA=operator.locator('.conversation-item').filter({hasText:'Посетитель А'}),roomB=operator.locator('.conversation-item').filter({hasText:'Посетитель Б'});
  await roomA.click();await operator.locator('#reply-input').fill('Черновик для А');await roomB.click();results.chatDraftAfterSwitch=await operator.locator('#reply-input').inputValue();await roomA.click();results.chatDraftRestored=await operator.locator('#reply-input').inputValue();
  await operator.locator('#reply-input').fill('Сообщение для А');
  await operator.evaluate(()=>{window.__originalTimeout=socket.timeout;socket.timeout=()=>({emit:(event,payload,callback)=>{window.__ack=()=>callback(null,{ok:true,message:{id:90001,conversation_id:payload.conversation_id,author:'operator',body:payload.body,created_at:'2026-11-20 09:00:00'}});}});});
  await operator.locator('#reply-send').click();await roomB.click();await operator.locator('#reply-input').fill('Новый черновик для Б');await operator.evaluate(()=>window.__ack());results.chatDraftAfterOldAck=await operator.locator('#reply-input').inputValue();
  await operator.evaluate(()=>socket.timeout=window.__originalTimeout);
  await roomA.focus();await operator.evaluate(()=>list());results.chatListFocus=await operator.evaluate(()=>({class:document.activeElement.className,text:document.activeElement.textContent?.slice(0,50)}));
  if(mode==='after'){
   assert.equal(results.crmFilter.otherStatuses,0);assert.equal(results.crmFilter.shown,2);
   assert.equal(results.chatDraftAfterSwitch,'');assert.equal(results.chatDraftRestored,'Черновик для А');assert.equal(results.chatDraftAfterOldAck,'Новый черновик для Б');assert.match(results.chatListFocus.class,/conversation-item/);assert.match(results.chatListFocus.text,/Посетитель А/);
  }
 }finally{await browser.close();await new Promise(r=>server.close(r));await new Promise(r=>chat.io.close(r));crmApp.db.close();chat.db.close();fs.mkdirSync(path.join(__dirname,'evidence'),{recursive:true});fs.writeFileSync(path.join(__dirname,'evidence/chat-regressions.json'),JSON.stringify(results,null,2));}
 console.log(JSON.stringify(results,null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
