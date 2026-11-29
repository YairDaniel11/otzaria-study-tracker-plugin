// בדיקות דטרמיניסטיות לליבה הטהורה של התוסף (ללא תלויות). הרצה: node tests/core.test.cjs
// הבדיקות מחלצות פונקציות מתוך src/index.html ומריצות אותן ב-vm עם DOM/bridge מדומים.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert');
const html=fs.readFileSync(require('node:path').join(__dirname,'..','src','index.html'),'utf8');
const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]);
const coreSrc=fs.readFileSync(require('node:path').join(__dirname,'..','src','core.js'),'utf8').replace(/\r\n/g,'\n');
const indexSrc=scripts.join('\n').replace(/\r\n/g,'\n');
const src=coreSrc+'\n'+indexSrc;
// 0) תקינות תחבירית של core.js ושל הסקריפט הפנימי, וגם של השניים יחד (אותו scope גלובלי)
new vm.Script(coreSrc);new vm.Script(indexSrc);new vm.Script(src);

function extractFn(name){
  const re=new RegExp('^(?:async )?function '+name+'\\b[\\s\\S]*?\\n}\\n','m');
  const m=src.match(re);assert(m,'function not found: '+name);return m[0];
}
function extractLine(re){const m=src.match(re);assert(m,'line not found: '+re);return m[0];}

let passed=0;
const _queue=[];
function test(name,fn){_queue.push([name,fn]);}
async function runAll(){for(const [name,fn] of _queue){await fn();passed++;console.log('ok - '+name);}console.log('\n'+passed+' tests passed');}

// ── T15: getEffectiveStudyOffset מול מימוש ייחוס (לולאה יום־יום) ──
const settings={excludeFriday:false,excludeShabbat:false};
const ctx=vm.createContext({settings,Date,Math});
vm.runInContext(extractLine(/function daysBetween[^\n]*\n/)+extractLine(/function isExcludedDay[^\n]*\n/)+extractFn('getEffectiveStudyOffset'),ctx);
function refOffset(startDate,toDate,exF,exS){
  if(!exF&&!exS)return Math.round((new Date(toDate).setHours(0,0,0,0)-new Date(startDate).setHours(0,0,0,0))/86400000);
  let count=0,d=new Date(startDate+'T12:00:00'),end=new Date(toDate+'T12:00:00');
  while(d<=end){const n=d.getDay();if(!((exF&&n===5)||(exS&&n===6)))count++;d.setDate(d.getDate()+1);}
  return count-1;
}
test('getEffectiveStudyOffset == reference (all start days, exclusions, leap year, DST, future)',()=>{
  const starts=['2024-02-25','2024-03-09','2024-10-26','2025-03-28','2025-10-25','2026-01-01','2023-12-31'];
  let n=0;
  for(const [exF,exS] of [[false,false],[true,false],[false,true],[true,true]]){
    settings.excludeFriday=exF;settings.excludeShabbat=exS;
    for(const st of starts){
      const base=new Date(st+'T12:00:00');
      for(let k=-10;k<800;k+=1){
        const d=new Date(base);d.setDate(d.getDate()+k);
        const to=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
        const got=(exF||exS)?ctx.getEffectiveStudyOffset(st,to):null;
        if(got===null)continue;
        assert.strictEqual(got,refOffset(st,to,exF,exS),`${st}->${to} F=${exF} S=${exS}`);n++;
      }
    }
  }
  assert(n>10000);
});

// ── T05: אינדקס סיכומים לפי יום/נושא + אי-סריקה ב-tick ──
function mkIdxCtx(sessions){
  let scans=0;
  const arr=sessions.slice();
  const wrapped=new Proxy(arr,{get(t,p,r){if(p==='filter'||p==='reduce'||p==='forEach'||p==='map')scans+=1e6;return Reflect.get(t,p,r);}});
  const c=vm.createContext({timerData:{sessions:wrapped,topics:[]},Map,Date});
  vm.runInContext(extractLine(/let _sessRev=0[^\n]*\n/)+extractFn('getSessIdx')+extractLine(/function daySec[^\n]*\n/)+extractLine(/function dayTopicSec[^\n]*\n/)+extractLine(/function dayTopicsByName[^\n]*\n/),c);
  return{c,arr,scans:()=>scans};
}
test('session index sums match reference; rebuilds only after change',()=>{
  const sessions=[];
  for(let i=0;i<5000;i++)sessions.push({date:'2026-11-'+String(1+i%28).padStart(2,'0'),topicId:'t'+(i%5),topicName:'T'+(i%5),durationSec:i%97});
  const {c,arr}=mkIdxCtx(sessions);
  for(let d=1;d<=28;d++){
    const ds='2026-11-'+String(d).padStart(2,'0');
    const ref=sessions.filter(s=>s.date===ds);
    assert.strictEqual(c.daySec(ds),ref.reduce((a,s)=>a+s.durationSec,0));
    for(let t=0;t<5;t++)assert.strictEqual(c.dayTopicSec(ds,'t'+t),ref.filter(s=>s.topicId==='t'+t).reduce((a,s)=>a+s.durationSec,0));
  }
  assert.strictEqual(c.daySec('2020-01-01'),0);
  const idx1=vm.runInContext('getSessIdx()',c);
  assert.strictEqual(vm.runInContext('getSessIdx()',c),idx1,'cached between ticks');
  vm.runInContext("timerData.sessions.push({date:'2026-11-01',topicId:'t0',topicName:'T0',durationSec:100});_sessRev++;",c);
  assert.notStrictEqual(vm.runInContext('getSessIdx()',c),idx1,'rebuilt after change');
  const by=c.dayTopicsByName('2026-11-01',{});assert(by.T0>=100);
});

// ── T04: ticker יחיד, ללא עדכון כשאין מה להציג; עצירה אטומית ──
test('single ticker: starts only when timer running+visible, stops otherwise',()=>{
  let intervals=0,live=0;const ids=new Set();
  const doc={hidden:false,addEventListener(){}};
  const c=vm.createContext({document:doc,Date,Math,parallelTimers:[],timerState:{running:false,elapsed:0,startTime:null},currentScreen:'timer',currentTimerTab:'entry',
    todayStr:()=>'2026-11-29',setInterval:f=>{intervals++;live++;const id=intervals;ids.add(id);return id;},clearInterval:id=>{if(ids.delete(id))live--;}});
  vm.runInContext(extractFn('syncTicker').replace(/^/,'let _uiTickId=null,_tickDay="";function _anyTimerRunning(){return timerState.running||parallelTimers.some(p=>p.running);}function _tickVisible(){return !document.hidden&&(currentScreen==="timer"||currentScreen==="home");}\n')+'function uiTick(){}',c);
  c.syncTicker();assert.strictEqual(live,0,'no timer -> no ticker');
  c.timerState.running=true;c.syncTicker();c.syncTicker();assert.strictEqual(live,1,'one ticker');
  c.parallelTimers.push({running:true});c.syncTicker();assert.strictEqual(live,1,'still one with parallel timers');
  c.currentScreen='settings';c.syncTicker();assert.strictEqual(live,0,'hidden screen -> stopped');
  c.currentScreen='home';c.syncTicker();assert.strictEqual(live,1);
  doc.hidden=true;c.syncTicker();assert.strictEqual(live,0,'document hidden -> stopped');
});
test('parallelTimerStop is atomic: double stop saves once',async()=>{
  const saved=[];let resolveSave;
  const c=vm.createContext({Date,Math,timerData:{sessions:[]},parallelTimers:[{id:'a',topicId:'t',topicName:'T',elapsed:30,running:false,startTime:null}],
    uid:()=>'x'+Math.random(),todayStr:()=>'2026-11-29',syncTicker(){},renderParallelTimers(){},renderTimerSessions(){},fmtDuration:String,
    saveTimer:()=>new Promise(r=>{saved.push(1);resolveSave=r;}),persistActive:async()=>{},Otzaria:{call:async()=>({})}});
  vm.runInContext(extractFn('parallelTimerStop'),c);
  const p1=c.parallelTimerStop('a'),p2=c.parallelTimerStop('a');
  await p2;resolveSave();await p1;
  assert.strictEqual(c.timerData.sessions.length,1);assert.strictEqual(saved.length,1);
});

// ── T14/T13: pool מוגבל של בקשות TOC ──
test('aggregateWholeWork keeps in-flight TOC requests <= pool size and preserves order',async()=>{
  let inflight=0,max=0;
  const parts=Array.from({length:30},(_,i)=>({title:'W, p'+i,bookId:'b'+i}));
  const c=vm.createContext({Math,Array,Promise,TOC_POOL_SIZE:4,
    Otzaria:{call:async(m,a)=>{if(m==='library.findBooks')return{data:[...parts,{title:'W',bookId:'w'}]};inflight++;max=Math.max(max,inflight);await new Promise(r=>setTimeout(r,2));inflight--;return{data:a.bookId};}},
    _cxWorkPrefix:t=>{const i=t.indexOf(',');return i>0?t.slice(0,i).trim():null;},
    analyzeToc:id=>({total:1,unitLabel:'פרק',titles:[id]})});
  vm.runInContext(extractFn('aggregateWholeWork'),c);
  const r=await c.aggregateWholeWork('W');
  assert(max<=4,'max inflight '+max);assert.strictEqual(r.parts,31);
  assert.strictEqual(r.titles[0],'p0 · b0');assert.strictEqual(r.titles[29],'p29 · b29');
});
test('getLibIndex shares one request and does not cache failures',async()=>{
  let calls=0,fail=true;
  const c=vm.createContext({Otzaria:{call:async()=>{calls++;await new Promise(r=>setTimeout(r,2));if(fail)throw new Error('x');return{success:true,data:{books:[{title:'A'}],categories:[]}};}},Promise});
  vm.runInContext(extractLine(/let _libIndex=null[^\n]*\n/)+extractFn('getLibIndex'),c);
  await Promise.all([c.getLibIndex(),c.getLibIndex(),c.getLibIndex()]);assert.strictEqual(calls,1);
  fail=false;const idx=await c.getLibIndex();assert.strictEqual(calls,2);assert.strictEqual(idx.length,1);
  await c.getLibIndex();assert.strictEqual(calls,2,'cached after success');
});

require('./extra.test.cjs')({test,assert,vm,fs,coreSrc,indexSrc,html,extractFn});

runAll().catch(e=>{console.error(e);process.exit(1);});
