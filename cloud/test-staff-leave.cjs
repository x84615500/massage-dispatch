'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),core=require('./core.cjs');
const date='2099-01-01',clock=new Date(date+'T14:00:00+08:00');
const empty=()=>({rosters:{[date]:{confirmed:true,people:[{id:'8',from:'11:00',to:'22:00'},{id:'15',from:'11:00',to:'22:00'}]}},bookings:[],jobs:[]});
test('leave preserves historical work without making absent staff available to new reservations',()=>{
 const s=empty();s.jobs=[{id:'work',date,staff:'8',start:660,bodyMinutes:60,footMinutes:0}];
 const result=core.removeStaff(s,date,'8',clock);assert.deepEqual(result.state.jobs,s.jobs);assert.equal(result.state.rosters[date].removedPeople[0].id,'8');assert.equal(result.warning,'');assert.doesNotThrow(()=>core.validateSchedule(result.state));
 assert.throws(()=>core.feasible(result.state,date,true,[{staff:'8',start:660,end:730}]),/排班|時間/);
 assert.throws(()=>core.feasible(result.state,date,true,[{staff:'8',start:900,end:970}]),/排班|時間/);
 assert.doesNotThrow(()=>core.feasible(result.state,date,true,[{staff:'15',start:900,end:970}]));
 const added=core.clone(result.state);added.jobs.push({id:'invalid-work',date,staff:'8',start:900,bodyMinutes:60,footMinutes:0});assert.throws(()=>core.admitChanges(added,result.state),/未排班/);
 const active=empty();active.jobs=[{id:'work',date,staff:'8',start:810,bodyMinutes:60,footMinutes:0}];assert.throws(()=>core.removeStaff(active,date,'8',clock),/工作/);assert.equal(active.rosters[date].people.length,2);
});
test('leave unassigns only the absent guest in mixed-person bookings and retains cancelled records',()=>{
 const s=empty();s.bookings=[{id:'a',date,time:'16:00',status:'pending',note:'keep',guests:[{staff:'8',bodyMinutes:60,footMinutes:0},{staff:'15',bodyMinutes:60,footMinutes:0}]},{id:'cancelled',date,time:'18:00',status:'cancelled',note:'history',guests:[{staff:'8',bodyMinutes:60,footMinutes:0}]}];
 const result=core.removeStaff(s,date,'8',clock);assert.equal(result.state.bookings[0].guests[0].staff,'');assert.equal(result.state.bookings[0].guests[1].staff,'15');assert.equal(result.state.bookings[1].guests[0].staff,'8');assert.match(result.warning,/剩餘人力/);assert.equal(s.bookings[0].guests[0].staff,'8');
});
