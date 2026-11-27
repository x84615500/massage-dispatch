const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),{PGlite}=require('@electric-sql/pglite'),core=require('./core.cjs'),server=require('./server.cjs'),line=require('./line.cjs'),api=require('../api/dispatch.js');
const ids=['6','8','15','27'],dates=Array.from({length:14},(_,i)=>'2099-01-'+String(i+1).padStart(2,'0')),empty=()=>({rosters:Object.fromEntries(dates.map(d=>[d,{confirmed:true,people:ids.map(id=>({id,from:'11:00',to:'22:00'}))}])),bookings:[],jobs:[]}),uuid=()=>crypto.randomUUID(),booking=(staff='6',time='12:00',date=dates[0])=>({date,time,guests:[{staff,bodyMinutes:60,footMinutes:0}]}),event={source:{type:'user',userId:'owner'}},user={id:'customer',email:'customer@example.com'};
test('consistency fixes against real isolated PostgreSQL transactions',async t=>{
 process.env.SUPABASE_URL='https://isolated.test';process.env.SUPABASE_SECRET_KEY='isolated';process.env.SUPABASE_PUBLISHABLE_KEY='public';process.env.BOOKING_OWNER_EMAIL='owner@example.com';process.env.LINE_CHANNEL_ACCESS_TOKEN='test';
 const db=new PGlite();await db.exec('create role anon;create role authenticated;create role service_role;');await db.exec(fs.readFileSync(__dirname+'/schema.sql','utf8'));await db.query("update dispatch_identity set line_user_id='owner'");
 let lose=false,barrier=null;const state=async()=>(await db.query('select revision,document from dispatch_state where id=1')).rows[0],pending=async()=>(await db.query("select * from dispatch_pending where actor='line:owner'")).rows[0];
 async function reset(document=empty()){await db.exec('truncate dispatch_requests,dispatch_pending,dispatch_audit');await db.query('update dispatch_state set revision=0,document=$1::jsonb',[JSON.stringify(document)]);}
 global.fetch=async(url,o={})=>{const u=new URL(url),path=u.pathname,b=o.body?JSON.parse(o.body):null;let value;try{
  if(u.hostname==='api.line.me')value={};else if(path==='/auth/v1/user')return {ok:true,json:async()=>({id:'admin',email:'owner@example.com',email_confirmed_at:'2026-01-01'})};
  else if(path.endsWith('/dispatch_state'))value=[await state()];else if(path.endsWith('/dispatch_identity'))value=[{line_user_id:'owner'}];
  else if(path.endsWith('/dispatch_pending')){const actor=(u.searchParams.get('actor')||'eq.line:owner').slice(3),code=u.searchParams.get('code')?.slice(3);
   if(o.method==='POST')value=(await db.query('insert into dispatch_pending(actor,code,payload,expires_at) values($1,$2,$3::jsonb,$4) returning *',[b.actor,b.code,JSON.stringify(b.payload),b.expires_at])).rows;
   else if(o.method==='PATCH')value=(await db.query('update dispatch_pending set code=$3,payload=$4::jsonb,expires_at=$5 where actor=$1 and code=$2 returning *',[actor,code,b.code,JSON.stringify(b.payload),b.expires_at])).rows;
   else if(o.method==='DELETE'){await db.query('delete from dispatch_pending where actor=$1 and ($2::text is null or code=$2)',[actor,code||null]);value=null;}
   else{value=(await db.query('select * from dispatch_pending where actor=$1',[actor])).rows;if(barrier){const wait=barrier;wait.count++;if(wait.count===2){barrier=null;wait.release();}await wait.promise;}}
  }else if(path.endsWith('/dispatch_commit')){value=(await db.query('select dispatch_commit($1,$2::jsonb,$3::uuid,$4,$5) as value',[b.p_revision,JSON.stringify(b.p_document),b.p_request,b.p_actor,b.p_action])).rows[0].value;if(lose){lose=false;throw Object.assign(Error('response lost'),{network:true});}}
  else throw Error('Unexpected request');return {ok:true,status:200,headers:{get:()=>null},text:async()=>JSON.stringify(value)};
 }catch(error){if(error.network)throw error;return {ok:false,status:409,text:async()=>JSON.stringify({code:error.code})};}};
 try{
 await t.test('lost response and exact replay recover success; changed contents or foreign actor cannot reuse request ID',async()=>{
  await reset();const requestId=uuid();lose=true;const result=await server.customerOperation({action:'customerCreate',booking:booking(),requestId},user);assert.match(result.message,/已完成/);assert.equal((await state()).document.bookings.length,1);
  const replay=await server.customerOperation({action:'customerCreate',booking:booking(),requestId},user);assert.match(replay.message,/已完成/);assert.equal((await state()).document.bookings.length,1);
  await assert.rejects(server.customerOperation({action:'customerCreate',booking:booking('8','14:00'),requestId},user),/其他內容/);
  await assert.rejects(server.customerOperation({action:'customerCreate',booking:booking(),requestId},{id:'other',email:'other@example.com'}),/其他內容/);
  assert.deepEqual(await server.customerOperation({action:'operationStatus',requestId},{id:'other'}),{processed:false});
 });
 await t.test('100 concurrent distinct slots retry conflicts without losing successful reservations',async()=>{
  await reset();const results=await Promise.allSettled(Array.from({length:100},(_,i)=>server.customerOperation({action:'customerCreate',requestId:uuid(),booking:{date:dates[Math.floor(i/56)],time:require('./availability.cjs').hh(660+(i%14)*40),guests:[{staff:ids[Math.floor((i%56)/14)],bodyMinutes:20,footMinutes:0}]}},{id:'c'+i,email:'c'+i+'@example.com'})));
  const ok=results.filter(r=>r.status==='fulfilled').length;console.log('CONCURRENT',ok,'/ 100');assert.equal(ok,100);assert.equal((await state()).document.bookings.length,100);
 });
 await t.test('two LINE workers append atomically and unrelated cancel cannot replace an active creation draft',async()=>{
  await reset();let release;const promise=new Promise(r=>release=r);barrier={count:0,release,promise};const responses=await Promise.all([line.handleLine(event,'新增預約 20990101 1200 身體6 指定8號 備註甲'),line.handleLine(event,'新增預約 20990101 1400 身體6 指定15號 備註乙')]);assert(responses.every(r=>r.includes('尚未寫入')));assert.equal((await pending()).payload.bookings.length,2);assert.match(await line.handleLine(event,'確認預約'),/成功寫入/);const s=await state();assert.equal(s.document.bookings.length,2);
  await line.handleLine(event,'新增預約 20990101 1700 身體6 指定27號');const before=(await pending()).code;assert.match(await line.handleLine(event,'取消預約 '+s.document.bookings[0].id),/其他待確認/);assert.equal((await pending()).code,before);
  for(const suffix of ['20990230 1530','20990102 2460'])assert.match(await line.handleLine(event,'修改預約 '+s.document.bookings[0].id+' '+suffix),/無效/);assert.equal((await pending()).code,before);
  await line.handleLine(event,'放棄預約');const replayEvent={...event,webhookEventId:'fixed-webhook-event'};const text='新增預約 20990102 1200 身體6';await line.handleLine(replayEvent,text);await line.handleLine(replayEvent,text);assert.equal((await pending()).payload.bookings.length,1);await line.handleLine(event,'確認預約');assert.match(await line.handleLine(replayEvent,text),/先前已處理/);assert.equal((await state()).document.bookings.filter(b=>b.date===dates[1]).length,1);
 });
 await t.test('roster removal and work overlapping pending booking are rejected on server',async()=>{
  const initial=core.saveBooking(empty(),{...booking('8','15:00'),status:'pending'}).state;await reset(initial);const document=core.clone(initial);document.rosters[dates[0]].people=document.rosters[dates[0]].people.filter(p=>p.id!=='8');
  await assert.rejects(server.operation({action:'saveState',revision:0,document,requestId:uuid()},'web:admin'),/班|排/);
  const work=core.clone(initial);work.jobs.push({id:'overlap',date:dates[0],staff:'8',start:900,bodyMinutes:60,footMinutes:0});await assert.rejects(server.operation({action:'saveState',revision:0,document:work,requestId:uuid()},'web:admin'),/衝突|不足/);assert.equal((await state()).revision,0);
 });
 await t.test('delta update of 6000 historical bookings stays small and server rejects stale same-record edits',async()=>{
  const document=empty();document.bookings=Array.from({length:6000},(_,i)=>({id:'history-'+i,date:'2020-01-01',time:'12:00',status:'cancelled',note:'historical note',customerName:'historical customer',customerPhone:'0000000000',guests:[{staff:ids[i%4],bodyMinutes:60,footMinutes:0}]}));await reset(document);
  const before=document.bookings[5999],after={...before,note:'updated'},changes={bookings:[{id:before.id,before,after}]},body={action:'saveChanges',revision:0,requestId:uuid(),changes};assert(Buffer.byteLength(JSON.stringify(body))<2048);
  let status,result;await api({method:'POST',headers:{authorization:'Bearer test'},body},{setHeader(){},status(n){status=n;return this},json(v){result=v;return this}});assert.equal(status,200);assert.equal(result.document.bookings[5999].note,'updated');
  await assert.rejects(server.operation({...body,requestId:uuid()},'web:admin'),/已被其他操作修改/);assert.equal((await state()).document.bookings.length,6000);
 });
 await t.test('customers receive explicit truncation marker without private fields',async()=>{const document=empty();document.bookings=Array.from({length:501},(_,i)=>({id:'b'+i,date:dates[0],time:'12:00',status:'pending',note:'private',createdBy:'other',guests:[{staff:'6',bodyMinutes:60,footMinutes:0}]}));const result=server.customerSchedule({document},{id:'customer'});assert.equal(result.truncated,true);assert.equal(result.bookings.length,500);assert(!JSON.stringify(result).includes('private'));});
 await t.test('leave unassigns reservations atomically, preserves customer fields and supports replay, editing and cancellation',async()=>{
  let initial=core.saveBooking(empty(),{...booking('8','15:00'),status:'confirmed',note:'keep',customerName:'客人',customerPhone:'123'}).state;initial.bookings[0].createdBy='customer';initial.bookings[0].customerEmail='customer@example.com';await reset(initial);
  const requestId=uuid(),result=await server.operation({action:'staffLeave',date:dates[0],staff:'8',revision:0,requestId},'web:admin');
  assert.equal(result.document.rosters[dates[0]].confirmed,true);assert(!result.document.rosters[dates[0]].people.some(p=>p.id==='8'));
  const row=result.document.bookings[0];assert.equal(row.guests[0].staff,'');assert.equal(row.status,'confirmed');assert.equal(row.note,'keep');assert.equal(row.createdBy,'customer');assert.equal(row.customerName,'客人');
  assert.equal((await server.operation({action:'staffLeave',date:dates[0],staff:'8',revision:0,requestId},'web:admin')).duplicate,true);
  await assert.rejects(server.operation({action:'staffLeave',date:dates[0],staff:'15',revision:0,requestId:uuid()},'web:admin'),/資料已更新/);
  const edited={...row,guests:[{...row.guests[0],staff:'15'}]};const saved=await server.operation({action:'saveChanges',changes:{bookings:[{id:row.id,before:row,after:edited}]},requestId:uuid()},'web:admin');assert.equal(saved.document.bookings[0].guests[0].staff,'15');
  const cancelled={...edited,status:'cancelled'};await server.operation({action:'saveChanges',changes:{bookings:[{id:row.id,before:edited,after:cancelled}]},requestId:uuid()},'web:admin');assert.equal((await state()).document.bookings[0].status,'cancelled');
 });
 await t.test('leave with insufficient capacity retains bookings and cancellations remain possible despite other conflicts',async()=>{
  const initial=empty();initial.rosters[dates[0]].people=initial.rosters[dates[0]].people.filter(p=>p.id==='8');initial.bookings=[{id:'a',...booking('8','15:00'),status:'confirmed',note:''},{id:'b',...booking('8','17:00'),status:'confirmed',note:''}];await reset(initial);
  const result=await server.operation({action:'staffLeave',date:dates[0],staff:'8',revision:0,requestId:uuid()},'web:admin');assert.match(result.message,/剩餘人力/);assert.equal(result.document.bookings.length,2);assert(result.document.bookings.every(b=>b.guests[0].staff===''));
  await assert.rejects(server.customerOperation({action:'customerCreate',booking:booking('','19:00'),requestId:uuid()},user),/班|時間/);
  const row=result.document.bookings[0];await server.operation({action:'saveChanges',changes:{bookings:[{id:row.id,before:row,after:{...row,status:'cancelled'}}]},requestId:uuid()},'web:admin');assert.equal((await state()).document.bookings[0].status,'cancelled');assert.equal((await state()).document.bookings[1].status,'confirmed');
  const second=(await state()).document.bookings[1];second.createdBy='customer';const current=await state();current.document.bookings[1]=second;await reset(current.document);const deleted=await server.customerOperation({action:'customerDelete',id:'b',requestId:uuid()},user);assert.match(deleted.message,/刪除/);
 });
 await t.test('customers cannot use leave and completed work remains historical rather than working capacity',async()=>{
  await reset();await assert.rejects(server.customerOperation({action:'staffLeave',date:dates[0],staff:'8',requestId:uuid()},user),/只能/);
  const initial=empty();initial.jobs=[{id:'active',date:dates[0],staff:'8',start:900,bodyMinutes:60,footMinutes:0}];assert.throws(()=>core.removeStaff(initial,dates[0],'8'),/工作/);
 });
 await t.test('confirmed shift updates are atomic, versioned, idempotent, and admin only',async()=>{
  const initial=empty();initial.bookings=[{id:'shift-booking',...booking('8','11:00'),status:'confirmed',note:'keep'}];await reset(initial);
  const input={action:'staffShift',date:dates[0],staff:'8',from:'11:30',to:'22:30',revision:0,requestId:uuid()};const saved=await server.operation(input,'web:admin');assert.equal(saved.document.rosters[dates[0]].confirmed,true);assert.equal(saved.document.rosters[dates[0]].people.find(p=>p.id==='8').from,'11:30');assert.equal(saved.document.bookings[0].guests[0].staff,'');assert.equal(saved.document.bookings[0].note,'keep');
  assert.equal((await server.operation(input,'web:admin')).duplicate,true);assert.equal((await state()).revision,1);await assert.rejects(server.operation({...input,requestId:uuid()},'web:admin'),/資料已更新/);await assert.rejects(server.operation({...input,revision:1,from:'12:00'},'web:admin'),/其他內容/);await assert.rejects(server.customerOperation({...input,requestId:uuid()},user),/客戶只能/);
 });
 }finally{await db.close();}
});
test('past current-day starts are rejected at minute precision',()=>{assert.throws(()=>core.futureStart('2026-10-29','11:00',new Date('2026-10-29T15:15:30+08:00')),/過去/);assert.doesNotThrow(()=>core.futureStart('2026-10-29','15:15',new Date('2026-10-29T15:15:30+08:00')));});
