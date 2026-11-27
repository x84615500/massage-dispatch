'use strict';
const crypto=require('node:crypto');
class BookingError extends Error {constructor(message,status=400){super(message);this.status=status;}}
const fail=(message,status)=>{throw new BookingError(message,status);};
const clone=x=>JSON.parse(JSON.stringify(x));
const dateOK=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x+'T12:00:00Z').toISOString().slice(0,10)===x;
const timeOK=x=>typeof x==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(x);
const minutes=x=>Number(x.slice(0,2))*60+Number(x.slice(3));
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const idOK=x=>typeof x==='string'&&/^\d+$/.test(x)&&Number.isSafeInteger(Number(x))&&Number(x)>0;
const body=x=>x.bodyMinutes===undefined?x.units*10:x.bodyMinutes;
const foot=x=>x.footMinutes===undefined?0:x.footMinutes;
const duration=x=>body(x)+foot(x);
function futureStart(date,time,now=new Date()){
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(p=>[p.type,p.value]));
  const current=parts.year+'-'+parts.month+'-'+parts.day+' '+parts.hour+':'+parts.minute;
  if(date+' '+time<current)fail('不能預約已經過去的日期或時間，請選擇現在或未來時段',409);
}
const serviceOK=x=>x&&Number.isSafeInteger(body(x))&&Number.isSafeInteger(foot(x))&&(body(x)===0||(body(x)>=20&&body(x)%10===0))&&(foot(x)===0||(foot(x)>=40&&(foot(x)-40)%15===0))&&duration(x)>0&&duration(x)<=1440;
function validate(state){
  if(!state||typeof state!=='object'||!state.rosters||Array.isArray(state.rosters)||typeof state.rosters!=='object'||!Array.isArray(state.bookings)||!Array.isArray(state.jobs))fail('資料格式不完整');
  if(state.bookings.length>20000||state.jobs.length>20000||Object.keys(state.rosters).length>4000)fail('資料量超過本版限制，請先匯出清理舊資料');
  for(const [date,r] of Object.entries(state.rosters)){
    if(!dateOK(date)||!r||typeof r.confirmed!=='boolean'||!Array.isArray(r.people)||r.people.length>50)fail('班表格式錯誤');
    const ids=new Set();for(const p of r.people){if(!p||!idOK(p.id)||!timeOK(p.from)||!timeOK(p.to)||p.from>=p.to||ids.has(p.id))fail('師傅班表格式錯誤');ids.add(p.id);}
    if(r.removedPeople!==undefined){if(!Array.isArray(r.removedPeople)||r.removedPeople.length>50)fail('請假歷史班表格式錯誤');const archived=new Set();for(const p of r.removedPeople){if(!p||!idOK(p.id)||!timeOK(p.from)||!timeOK(p.to)||p.from>=p.to||archived.has(p.id))fail('請假歷史班表格式錯誤');archived.add(p.id);}}
  }
  const ids=new Set();for(const b of state.bookings){
    if(!b||typeof b.id!=='string'||b.id.length>100||ids.has(b.id)||!dateOK(b.date)||!timeOK(b.time)||!['pending','confirmed','cancelled'].includes(b.status)||typeof b.note!=='string'||b.note.length>2000||!Array.isArray(b.guests)||b.guests.length<1||b.guests.length>20)fail('預約格式錯誤');
    ids.add(b.id);const staff=new Set();for(const g of b.guests){if(!serviceOK(g)||(g.staff!==''&&!idOK(g.staff)))fail('客人服務格式錯誤');if(g.staff&&staff.has(g.staff))fail('同一筆預約不能重複指定同位師傅');if(g.staff)staff.add(g.staff);}
  }
  const jobIDs=new Set();for(const j of state.jobs){if(!j||typeof j.id!=='string'||jobIDs.has(j.id)||!dateOK(j.date)||!idOK(j.staff)||!Number.isFinite(j.start)||j.start<0||j.start>=1440||!serviceOK(j))fail('工作紀錄格式錯誤');jobIDs.add(j.id);}
  return state;
}
function feasible(state,date,includePending=false,extraTasks=[]){
  const roster=state.rosters[date];
  const tasks=[...extraTasks];
  for(const b of state.bookings)if(b.date===date&&(b.status==='confirmed'||includePending&&b.status==='pending'))for(const g of b.guests)tasks.push({start:minutes(b.time),end:minutes(b.time)+duration(g)+10,staff:g.staff});
  for(const j of state.jobs)if(j.date===date)tasks.push({start:j.start,end:j.start+duration(j)+10,staff:j.staff,work:true});
  if(!tasks.length)return true;
  if(!roster)fail('預約或工作缺少當日班表',409);
  const list=tasks.map(t=>({...t,candidates:[...roster.people,...(t.work?roster.removedPeople||[]:[])].filter(p=>(!t.staff||p.id===t.staff)&&minutes(p.from)<=t.start&&minutes(p.to)>=t.end).map(p=>p.id)})).sort((a,b)=>a.candidates.length-b.candidates.length||a.start-b.start);
  if(list.some(t=>!t.candidates.length))fail('指定師傅未排班或時段超出上下班時間',409);
  const assigned=new Map();let visited=0;
  function solve(index){if(++visited>100000)fail('排班檢查過於複雜，請指定師傅後重試',409);if(index===list.length)return true;const t=list[index];for(const staff of t.candidates){const spans=assigned.get(staff)||[];if(spans.every(s=>t.end<=s.start||s.end<=t.start)){assigned.set(staff,[...spans,t]);if(solve(index+1))return true;assigned.set(staff,spans);}}return false;}
  if(!solve(0))fail('時段衝突或人力不足，包含服務後10分鐘整理',409);return true;
}
function validateSchedule(state){validate(state);const dates=new Set([...state.bookings.filter(b=>b.status==='confirmed').map(b=>b.date),...state.jobs.map(j=>j.date)]);for(const date of dates)feasible(state,date);return state;}
// Cancellation and metadata edits must remain possible when an existing schedule needs repair.
function recoveryOnly(next,previous){
  if(JSON.stringify(next.rosters)!==JSON.stringify(previous.rosters)||JSON.stringify(next.jobs)!==JSON.stringify(previous.jobs)||next.bookings.length!==previous.bookings.length)return false;
  const old=new Map(previous.bookings.map(b=>[b.id,b]));
  return next.bookings.every(b=>{const before=old.get(b.id);return before&&(b.status==='cancelled'||JSON.stringify([b.date,b.time,b.guests,b.status])===JSON.stringify([before.date,before.time,before.guests,before.status]));});
}
function removeStaff(state,date,staff,clock=new Date()){
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(clock).map(p=>[p.type,p.value]));
  const currentDate=parts.year+'-'+parts.month+'-'+parts.day,now=Number(parts.hour)*60+Number(parts.minute);
  validate(state);if(!dateOK(date)||date<currentDate||!idOK(staff))fail('請選擇今天或未來的班表與有效師傅號碼');
  const next=clone(state),r=next.rosters[date],person=r?.people.find(p=>p.id===staff);if(!person)fail('這位師傅已不在當日班表，請重新讀取雲端',409);
  // Preserve work history. A running service cannot silently be reassigned.
  if(next.jobs.some(j=>j.date===date&&j.staff===staff&&(date>currentDate||j.start+duration(j)+10>now)))fail('這位師傅仍有進行中或未來的工作，請先結束或調整工作紀錄後再請假',409);
  r.people=r.people.filter(p=>p.id!==staff);
  const history=next.jobs.filter(j=>j.date===date&&j.staff===staff);
  if(history.length){const previous=(r.removedPeople||[]).find(p=>p.id===staff);r.removedPeople=(r.removedPeople||[]).filter(p=>p.id!==staff);r.removedPeople.push({...person,from:previous&&previous.from<person.from?previous.from:person.from,to:previous&&previous.to>person.to?previous.to:person.to});}
  const affected=[];for(const b of next.bookings)if(b.date===date&&b.status!=='cancelled'&&b.guests.some(g=>g.staff===staff)){for(const g of b.guests)if(g.staff===staff)g.staff='';affected.push(b.id);}
  validate(next);let warning='';try{feasible(next,date,true);}catch(error){if(error.status!==409)throw error;warning='剩餘人力無法完整安排現有預約，請改派、調整時間或取消；完成前無法新增或確認衝突時段。';}
  return {state:next,affected,warning};
}
function changeShift(state,date,staff,from,to,clock=new Date()){
  validate(state);
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(clock).map(p=>[p.type,p.value]));
  const currentDate=parts.year+'-'+parts.month+'-'+parts.day,now=Number(parts.hour)*60+Number(parts.minute);
  if(!dateOK(date)||date<currentDate||!idOK(staff)||!timeOK(from)||!timeOK(to)||from>=to)fail('請選擇今天或未來日期，並填入有效的上下班時間');
  const next=clone(state),r=next.rosters[date],p=r?.people.find(p=>p.id===staff);if(!p)fail('這位師傅已不在當日班表，請重新讀取雲端',409);
  const outside=(start,end)=>start<minutes(from)||end>minutes(to);
  const affectedWork=next.jobs.filter(j=>j.date===date&&j.staff===staff&&outside(j.start,j.start+duration(j)+10));
  if(affectedWork.some(j=>date>currentDate||j.start+duration(j)+10>now))fail('新班別會影響進行中或未來的工作，請先處理該筆工作後再修改',409);
  if(affectedWork.length){const previous=(r.removedPeople||[]).find(x=>x.id===staff);r.removedPeople=(r.removedPeople||[]).filter(x=>x.id!==staff);r.removedPeople.push({...p,from:previous&&previous.from<p.from?previous.from:p.from,to:previous&&previous.to>p.to?previous.to:p.to});}
  p.from=from;p.to=to;
  const affected=[];for(const b of next.bookings)if(b.date===date&&b.status!=='cancelled'){
    let changed=false;for(const g of b.guests)if(g.staff===staff&&outside(minutes(b.time),minutes(b.time)+duration(g)+10)){g.staff='';changed=true;}if(changed)affected.push(b.id);
  }
  validate(next);let warning='';try{feasible(next,date,true);}catch(error){if(error.status!==409)throw error;warning='剩餘人力無法完整安排現有預約，請改派、調整時間或取消；完成前無法新增或確認衝突時段。';}
  return {state:next,affected,warning};
}
function admitBookings(state,ids){
  validate(state);const dates=new Set();for(const id of ids){const row=state.bookings.find(b=>b.id===id);if(!row||row.status==='cancelled')continue;dates.add(row.date);}
  for(const date of dates){if(!state.rosters[date]?.confirmed)fail('這天班表尚未確認，暫時無法預約，請選擇其他日期或聯絡管理者',409);feasible(state,date,true);}return state;
}
function admitChanges(next,previous){
  const old=new Map(previous.bookings.map(b=>[b.id,b]));
  const slot=b=>JSON.stringify([b.date,b.time,b.guests]);
  const changed=next.bookings.filter(b=>{const before=old.get(b.id);return b.status!=='cancelled'&&(!before||before.status==='cancelled'||slot(before)!==slot(b)||before.status!==b.status);});
  for(const b of changed)futureStart(b.date,b.time);
  admitBookings(next,changed.map(b=>b.id));
  const touched=new Set();for(const date of new Set([...Object.keys(next.rosters),...Object.keys(previous.rosters)]))if(JSON.stringify(next.rosters[date])!==JSON.stringify(previous.rosters[date]))touched.add(date);
  const oldJobs=new Map(previous.jobs.map(j=>[j.id,j]));for(const j of next.jobs)if(JSON.stringify(j)!==JSON.stringify(oldJobs.get(j.id))){if(!next.rosters[j.date]?.people.some(p=>p.id===j.staff&&minutes(p.from)<=j.start&&minutes(p.to)>=j.start+duration(j)+10))fail('工作紀錄的師傅未排班或超出上下班時間',409);touched.add(j.date);}
  for(const date of touched){const active=next.bookings.filter(b=>b.date===date&&b.status!=='cancelled'),work=next.jobs.some(j=>j.date===date);
    if(active.length||work){if(!next.rosters[date])fail('這天已有預約或工作，班表調整必須保留有效班表',409);feasible(next,date,true);}}
  return next;
}
function saveBooking(state,input,existingId){
  const next=clone(state);const index=existingId?next.bookings.findIndex(b=>b.id===existingId):-1;
  if(existingId&&index<0)fail('找不到預約',404);
  const old=index>=0?next.bookings[index]:null;
  const booking={id:old?.id||'B-'+crypto.randomUUID().slice(0,8).toUpperCase(),date:input.date??old?.date,time:input.time??old?.time,guests:input.guests??old?.guests,note:input.note??old?.note??'',status:input.status??old?.status??'pending',customerName:input.customerName??old?.customerName??'',customerPhone:input.customerPhone??old?.customerPhone??''};
  if(old?.createdBy)booking.createdBy=old.createdBy;if(old?.customerEmail)booking.customerEmail=old.customerEmail;
  if(typeof booking.customerName!=='string'||booking.customerName.length>100||typeof booking.customerPhone!=='string'||booking.customerPhone.length>40)fail('客人姓名或電話格式錯誤');
  if(booking.date<today()&&!existingId)fail('不能新增過去日期的預約');
  if(booking.status!=='cancelled'&&(!old||old.status==='cancelled'||old.status!==booking.status||old.date!==booking.date||old.time!==booking.time))futureStart(booking.date,booking.time);
  if(booking.status==='confirmed'&&!next.rosters[booking.date]?.confirmed)fail('請先確認當日班表，再確認預約',409);
  if(index>=0)next.bookings[index]=booking;else next.bookings.push(booking);
  if(recoveryOnly(next,state))validate(next);else validateSchedule(next);return {state:next,booking};
}
function cancelBooking(state,id){return saveBooking(state,{status:'cancelled'},id);}
function previewPurge(state,before){
  if(!dateOK(before)||before>=today())fail('只能清理今日以前的紀錄');
  const bookings=state.bookings.filter(b=>b.date<before&&['confirmed','cancelled'].includes(b.status));
  const remainingDates=new Set(state.bookings.filter(b=>!bookings.includes(b)).map(b=>b.date));
  const jobs=state.jobs.filter(j=>j.date<before&&!remainingDates.has(j.date));
  return {before,bookingIds:bookings.map(b=>b.id),jobIds:jobs.map(j=>j.id)};
}
function purge(state,preview){const next=clone(state),bookings=new Set(preview.bookingIds),jobs=new Set(preview.jobIds);next.bookings=next.bookings.filter(b=>!bookings.has(b.id));next.jobs=next.jobs.filter(j=>!jobs.has(j.id));const used=new Set([...next.bookings.map(b=>b.date),...next.jobs.map(j=>j.date)]);for(const d of Object.keys(next.rosters))if(d<preview.before&&!used.has(d))delete next.rosters[d];return validateSchedule(next);}
function bookingText(b){return `${b.id}｜${b.date} ${b.time}｜${b.guests.length}人｜${b.status==='confirmed'?'已確認':b.status==='cancelled'?'已取消':'待確認'}\n`+b.guests.map((g,i)=>`${i+1}. ${g.staff?g.staff+'號':'不指定'}｜身體${body(g)}分鐘／腳底${foot(g)}分鐘`).join('\n')+(b.customerName?'\n客人：'+b.customerName:'')+(b.note?'\n備註：'+b.note:'');}
module.exports={BookingError,fail,clone,dateOK,timeOK,today,minutes,body,foot,duration,validate,feasible,validateSchedule,admitBookings,admitChanges,saveBooking,cancelBooking,previewPurge,purge,bookingText,futureStart,recoveryOnly,removeStaff,changeShift};
