'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),core=require('./core.cjs');
const date='2099-01-01',clock=new Date(date+'T14:00:00+08:00'),empty=()=>({rosters:{[date]:{confirmed:true,people:[{id:'8',from:'11:00',to:'22:00'},{id:'15',from:'11:00',to:'22:30'}]}},bookings:[],jobs:[]});
const row=(id,time,staff='8',status='confirmed')=>({id,date,time,status,note:'keep',customerName:'客人',guests:[{staff,bodyMinutes:20,footMinutes:0}]});
test('confirmed early shift can become late and keeps compatible bookings, unassigns only incompatible guests',()=>{
 const s=empty();s.bookings=[row('early','11:00'),row('valid','15:00'),row('cancelled','11:00','8','cancelled')];
 const out=core.changeShift(s,date,'8','11:30','22:30',clock);assert.equal(out.state.rosters[date].confirmed,true);assert.equal(out.state.rosters[date].people[0].from,'11:30');assert.deepEqual(out.affected,['early']);assert.equal(out.state.bookings[0].guests[0].staff,'');assert.equal(out.state.bookings[1].guests[0].staff,'8');assert.equal(out.state.bookings[2].guests[0].staff,'8');assert.equal(out.state.bookings[0].customerName,'客人');assert.equal(out.state.bookings[0].status,'confirmed');assert.equal(out.warning,'');assert.equal(s.rosters[date].people[0].from,'11:00');
});
test('shortening uses service plus cleanup; pending and mixed guests retain unaffected assignments',()=>{
 const s=empty();const b=row('edge','21:31','8','pending');b.guests.push({staff:'15',bodyMinutes:20,footMinutes:0});s.bookings=[b];
 const out=core.changeShift(s,date,'8','11:00','22:00',clock);assert.deepEqual(out.affected,['edge']);assert.equal(out.state.bookings[0].guests[0].staff,'');assert.equal(out.state.bookings[0].guests[1].staff,'15');assert.match(out.warning,/剩餘人力/);
});
test('ongoing work blocks unsafe edits; completed work survives shift changes and later leave',()=>{
 const s=empty();s.jobs=[{id:'past',date,staff:'8',start:660,bodyMinutes:60,footMinutes:0}];
 const out=core.changeShift(s,date,'8','14:00','22:00',clock);assert.doesNotThrow(()=>core.validateSchedule(out.state));const leave=core.removeStaff(out.state,date,'8',clock);assert.doesNotThrow(()=>core.validateSchedule(leave.state));assert.deepEqual(leave.state.jobs,s.jobs);assert.equal(leave.state.rosters[date].removedPeople[0].from,'11:00');
 const active=empty();active.jobs=[{id:'active',date,staff:'8',start:810,bodyMinutes:60,footMinutes:0}];assert.throws(()=>core.changeShift(active,date,'8','14:00','22:00',clock),/工作/);
});
test('invalid intervals and past dates are rejected, existing unconfirmed rosters stay unconfirmed',()=>{
 for(const [from,to] of [['22:00','11:00'],['11:00','11:00'],['25:00','26:00']])assert.throws(()=>core.changeShift(empty(),date,'8',from,to,clock),/有效/);
 assert.throws(()=>core.changeShift(empty(),'2098-12-31','8','11:00','22:00',clock),/日期/);const s=empty();s.rosters[date].confirmed=false;assert.equal(core.changeShift(s,date,'8','11:30','22:30',clock).state.rosters[date].confirmed,false);
});
