'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),{chromium}=require('C:/Users/x8461/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const path=require('node:path'),backend=process.env.BOOKING_TEST_BACKEND||__dirname,core=require(path.join(backend,'core.cjs')),api=require(path.join(backend,'../api/dispatch.js'));
process.env.SUPABASE_URL='https://isolated.test';process.env.SUPABASE_SECRET_KEY='test-only';process.env.SUPABASE_PUBLISHABLE_KEY='public';process.env.BOOKING_OWNER_EMAIL='owner@example.com';
const date='2099-01-01';let current={revision:0,document:{rosters:{[date]:{confirmed:true,people:[{id:'8',from:'11:00',to:'22:00'},{id:'15',from:'11:00',to:'22:00'}]}},bookings:[{id:'b',date,time:'15:00',status:'confirmed',note:'保留客人資料',customerName:'測試客人',guests:[{staff:'8',bodyMinutes:60,footMinutes:0}]}],jobs:[]}},reject=false,lose=false;
global.fetch=async(url,options={})=>{const path=new URL(url).pathname;let value;
 if(path==='/auth/v1/user')return {ok:true,json:async()=>({id:'owner',email:'owner@example.com',email_confirmed_at:'2026-01-01'})};
 if(path.endsWith('/dispatch_state'))value=[core.clone(current)];
 else if(path.endsWith('/dispatch_identity')||path.endsWith('/dispatch_pending'))value=[];
 else if(path.endsWith('/dispatch_commit')){const body=JSON.parse(options.body);assert.equal(body.p_revision,current.revision);current={revision:current.revision+1,document:body.p_document};value=current;}
 else throw Error('Unexpected isolated request: '+path);
 return {ok:true,status:200,text:async()=>JSON.stringify(value)};
};
(async()=>{const browser=await chromium.launch({headless:true,channel:'chrome'});try{
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.context().route('https://massage.test/**',r=>r.fulfill({contentType:r.request().url().endsWith('.js')?'application/javascript':'text/html',body:fs.readFileSync(__dirname+(r.request().url().endsWith('.js')?'/browser.js':'/../index.html'),'utf8')}));
 await page.context().route('https://line-ai-bot-swart.vercel.app/api/dispatch**',async route=>{const req=route.request(),url=new URL(req.url()),body=req.method()==='POST'?req.postDataJSON():undefined;
  if(body?.action==='staffLeave'&&reject)return route.fulfill({status:409,json:{error:'資料已更新，請重新讀取'}});
  let code=200,output;const res={setHeader(){},status(value){code=value;return this;},json(value){output=value;},end(){}};
  await api({method:req.method(),headers:{origin:'https://x84615500.github.io',authorization:'Bearer test'},query:Object.fromEntries(url.searchParams),body},res);
  if(body?.action==='staffLeave'&&lose){lose=false;return route.abort('failed');}
  await route.fulfill({status:code,json:output});
 });
 await page.addInitScript(()=>{sessionStorage.setItem('dispatch-session',JSON.stringify({access_token:'test',expires_at:4102444800}));});
 await page.goto('https://massage.test/');await page.waitForFunction(()=>DispatchCloud?.active);await page.locator('#tab-booking').click();await page.locator('#tab-future').click();await page.locator('#futureDate').fill(date);await page.locator('#futureDate').dispatchEvent('change');
 await page.locator('#toggle-future-roster').click();
 await page.locator('[data-editshift="8"]').click();await page.locator('#shift-dialog input[value="late"]').check();await page.locator('#shift-form [type=submit]').click();await page.waitForFunction(()=>!DispatchCloud.pending);assert.equal(current.document.rosters[date].people[0].from,'11:30');assert.equal(current.document.rosters[date].confirmed,true);assert.equal(current.document.bookings[0].guests[0].staff,'8');assert.equal(await page.locator('#shift-dialog').isVisible(),false);console.log('PASS confirmed roster changes early to late and preserves compatible reservation');
 await page.locator('[data-editshift="8"]').click();await page.locator('#shift-from').fill('14:00');await page.locator('#shift-to').fill('21:00');await page.locator('#shift-form [type=submit]').click();await page.waitForFunction(()=>!DispatchCloud.pending);assert.equal(current.document.rosters[date].people[0].from,'14:00');assert.equal(current.document.rosters[date].confirmed,true);console.log('PASS custom hours save on confirmed roster');
 await page.locator('#futureStaff').fill('16');await page.locator('#futureStaffForm [type=submit]').click();await page.waitForFunction(()=>!DispatchCloud.pending);assert.equal(current.document.rosters[date].confirmed,true);assert(current.document.rosters[date].people.some(p=>p.id==='16'));console.log('PASS adding staff preserves already confirmed roster');
 const before=core.clone(current);page.once('dialog',d=>d.dismiss());await page.locator('[data-removefuture="8"]').click();assert.deepEqual(current,before);console.log('PASS rejecting confirmation leaves schedule and bookings untouched');
 reject=true;page.once('dialog',d=>d.accept());await page.locator('[data-removefuture="8"]').click();await page.waitForFunction(()=>!DispatchCloud.pending);assert.deepEqual(current,before);assert.match(await page.locator('#cloud-status').innerText(),/資料已更新/);console.log('PASS rejected stale operation leaves no ghost mutations');reject=false;
 lose=true;page.once('dialog',d=>d.accept());await page.locator('[data-removefuture="8"]').click();await page.waitForFunction(()=>!DispatchCloud.pending);assert.equal(current.revision,before.revision+1);assert.equal(current.document.bookings[0].guests[0].staff,'');assert.equal(await page.locator('[data-removefuture="8"]').count(),0);assert.match(await page.locator('#future-list').innerText(),/不指定/);assert.match(await page.locator('#future-list').innerText(),/測試客人/);console.log('PASS leave persists atomic unassignment and recovers lost response without repeating');
 await page.locator('[data-edit="b"]').click();await page.locator('[data-staff]').fill('15');await page.locator('#bookingForm [type=submit]').click();await page.waitForFunction(()=>!DispatchCloud.pending);assert.equal(current.document.bookings[0].guests[0].staff,'15');console.log('PASS editing formerly specified confirmed reservation saves to server');
 page.once('dialog',d=>d.accept());await page.locator('[data-cancel="b"]').click();await page.waitForFunction(()=>!DispatchCloud.pending);assert.equal(current.document.bookings[0].status,'cancelled');assert.equal(await page.locator('[data-edit="b"]').count(),0);console.log('PASS cancelling formerly specified booking persists and disappears from list');
 await page.locator('#cloud-refresh').click();await page.waitForFunction(()=>!DispatchCloud.pending);assert.equal(current.document.bookings[0].status,'cancelled');assert.deepEqual(errors,[]);console.log('PASS refreshed cloud state preserves cancellation and removed staff');
 }finally{await browser.close();}})().catch(error=>{console.error(error);process.exitCode=1;});
