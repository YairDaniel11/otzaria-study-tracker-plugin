// בדיקות נוספות: מודל מפה, תזמון תזכורות, שמירה מסודרת, שחזור טיימרים, i18n, אריזה.
// נטענות מ-core.test.cjs (אותו runner). דטרמיניסטיות: סופרות עבודה ולא מודדות זמן.
module.exports=function({test,assert,vm,fs,coreSrc,indexSrc,html,extractFn}){
  const path=require('node:path');
  const SRC=path.join(__dirname,'..','src');

  // ── helpers ──
  function mkRng(seed){let s=seed>>>0;return()=>{s=(s*1664525+1013904223)>>>0;return s/4294967296;};}
  // סביבת core.js מבודדת עם גשר/אחסון מדומים
  function mkCore(extra){
    const store=new Map(),calls=[];
    const bridge={store,calls,failSet:false,failSchedule:new Set(),scheduled:new Map(),
      async call(method,p){
        calls.push(method);
        if(method==='storage.get'){return{success:true,data:store.has(p.key)?JSON.parse(store.get(p.key)):null};}
        if(method==='storage.set'){if(bridge.failSet)throw new Error('boom');store.set(p.key,JSON.stringify(p.value));return{success:true};}
        if(method==='notifications.scheduleSystem'){if(bridge.failSchedule.has(p.id))return{success:false};bridge.scheduled.set(p.id,{...p});return{success:true,data:{id:p.id}};}
        if(method==='notifications.cancel'){bridge.scheduled.delete(p.id);return{success:true};}
        if(method==='notifications.cancelAll'){bridge.scheduled.clear();return{success:true};}
        return{success:true,data:true};
      }};
    const ctx=vm.createContext({Otzaria:bridge,console,Date,Math,Map,Set,Uint8Array,Promise,setTimeout,clearTimeout,JSON,Object,Array,...extra});
    vm.runInContext(coreSrc,ctx);
    return{ctx,bridge,run:s=>vm.runInContext(s,ctx)};
  }

  // ── T06: מודל מפה קומפקטי מול מימוש ייחוס (flat מלא כמו הקוד הישן) ──
  function refFlatCustom(b){
    if(Array.isArray(b.books))return b.books.flatMap(bk=>Array.from({length:bk.total},(_,i)=>({seder:b.name,name:bk.name,idx:i+1,title:(bk.titles&&bk.titles[i])||''})));
    return Array.from({length:b.total},(_,i)=>({seder:b.name,name:b.name,idx:i+1,title:(b.titles&&b.titles[i])||''}));
  }
  function refIndices(flat,td,days,startIdx){
    const key=x=>`${x.name}_${x.idx}`;
    let indices=[],mainCycle=flat.length-startIdx;
    if(days<mainCycle){for(let i=startIdx;i<=startIdx+days;i++)if(i<flat.length)indices.push(i);}
    else{for(let i=startIdx;i<flat.length;i++)indices.push(i);const overflow=days-mainCycle+1;let debts=[];for(let i=0;i<startIdx;i++)if(!(td.progress||{})[key(flat[i])])debts.push(i);indices.push(...debts.slice(0,overflow));}
    return indices;
  }
  function descIndices(d){const out=[];for(let i=d.lo;i<=d.hi;i++)out.push(i);return out.concat(d.debts);}
  function randomBook(rnd,id,cat){
    const mkTitles=n=>rnd()<0.5?null:Array.from({length:n},(_,i)=>rnd()<0.7?'כ'+i:'');
    if(cat){const books=Array.from({length:1+Math.floor(rnd()*4)},(_,i)=>{const total=1+Math.floor(rnd()*30);return{name:'ספר'+i+'_x',total,titles:mkTitles(total)};});
      return{id,name:'קט'+id,isCategory:true,books,total:books.reduce((s,b)=>s+b.total,0)};}
    const total=1+Math.floor(rnd()*60);return{id,name:'ספר'+id,total,titles:mkTitles(total)};
  }
  test('compact map model == reference flat/indices/stats (builtin + custom + category, random progress/pace/defer)',()=>{
    const {ctx,run}=mkCore();
    const rnd=mkRng(7);
    let checked=0;
    for(let iter=0;iter<150;iter++){
      const cat=rnd()<0.4,b=randomBook(rnd,'cx_'+iter,cat),flat=refFlatCustom(b);
      const hpI=Math.floor(rnd()*flat.length),hp=flat[hpI];
      const prog={};flat.forEach(x=>{const r=rnd();if(r<0.3)prog[`${x.name}_${x.idx}`]=r<0.1?1:2;});
      const setup=new Date();setup.setDate(setup.getDate()-Math.floor(rnd()*80));
      const td={...b,setup_date:setup.toISOString().slice(0,10),pace:[1,1,2,3,0.5][Math.floor(rnd()*5)],defer_days:Math.floor(rnd()*4),holding_point:{name:hp.name,idx:hp.idx},progress:prog};
      ctx.__b=td;run('mapData={active_tracks:[],custom_books:[__b],grid_view:"circle"};rebuildCustomRefs();');
      const t=b.id;
      assert.strictEqual(run(`trackLen("${t}")`),flat.length);
      for(let i=0;i<flat.length;i+=Math.max(1,Math.floor(flat.length/9))){const it=run(`trackItemAt("${t}",${i})`);assert.deepStrictEqual({...it},flat[i]);}
      assert.strictEqual(run(`getMapStartIdx("${t}")`),hpI);
      const days=run(`getMapEffectiveProgress("${t}")`);
      const refI=refIndices(flat,td,days,hpI);
      const d=run(`getMapDaily("${t}")`);
      assert.deepStrictEqual(descIndices(d),refI,'daily indices iter '+iter);
      const key=x=>`${x.name}_${x.idx}`;
      const refMissing=refI.filter(i=>!prog[key(flat[i])]);
      ctx.__d=d;const mm=run(`mapDailyMissing("${t}",__d,2)`);
      assert.strictEqual(mm.count,refMissing.length);assert.deepStrictEqual([...mm.first],refMissing.slice(0,2));
      const e=run(`getTrackStatus("${t}")`);
      assert.strictEqual(e.learned,Object.values(prog).filter(v=>v>0).length);
      const names=[...new Set(flat.map(x=>x.name))];
      for(const nm of names){const items=flat.filter(x=>x.name===nm);const s=run(`bookStats("${t}",${JSON.stringify(nm)})`);
        assert.strictEqual(s.total,items.length);assert.strictEqual(s.learned,items.filter(x=>prog[key(x)]>0).length);assert.strictEqual(s.completed,items.filter(x=>prog[key(x)]===2).length);}
      // סימונים נקודתיים: הסטטוס המצטבר זהה לבנייה מחדש מאפס
      for(let s=0;s<10;s++){const x=flat[Math.floor(rnd()*flat.length)],v=Math.floor(rnd()*3);ctx.__k=key(x);ctx.__v=v;run(`mapSetStatus("${t}",__k,__v)`);}
      const inc=run(`getTrackStatus("${t}")`),incSt=Array.from(inc.st),incL=inc.learned;
      run(`_statusCache.clear()`);const fresh=run(`getTrackStatus("${t}")`);
      assert.deepStrictEqual(Array.from(fresh.st),incSt);assert.strictEqual(fresh.learned,incL);
      checked++;
    }
    assert.strictEqual(checked,150);
    // מסלולים מובנים: אורך וגבולות
    ['shas','nach','mishna'].forEach(t=>{
      const flat=vm.runInContext(`(function(){let l=[];const db=${t==='shas'?'SHAS_DB':t==='nach'?'NACH_DB':'MISHNA_DB'},first=${t==='shas'?2:1};for(const s in db)for(const n in db[s])for(let p=first;p<=db[s][n];p++)l.push({seder:s,name:n,idx:p});return l;})()`,ctx);
      assert.strictEqual(run(`trackLen("${t}")`),flat.length);
      for(const i of [0,1,Math.floor(flat.length/2),flat.length-1])assert.deepStrictEqual({...run(`trackItemAt("${t}",${i})`)},{...flat[i],title:''});
      const f=flat[Math.floor(flat.length/3)];assert.strictEqual(run(`trackFindIndex("${t}",${JSON.stringify(f.name)},${f.idx})`),Math.floor(flat.length/3));
    });
  });
  test('map hot paths do no per-unit allocation: toggle/bulk/daily on a 100k-unit book never materialize unit objects',()=>{
    const {ctx,run}=mkCore();
    const b={id:'cx_big',name:'גדול',total:100000,titles:null,setup_date:'2026-01-01',pace:3,defer_days:0,holding_point:{name:'גדול',idx:5},progress:{}};
    ctx.__b=b;run('mapData={active_tracks:[],custom_books:[__b],grid_view:"circle"};rebuildCustomRefs();');
    let calls=0;ctx.__spy=()=>{calls++;};
    run('const _origFlat=getFlatList;getFlatList=function(t){__spy();return _origFlat(t);};');
    for(let i=0;i<50;i++){ctx.__k='גדול_'+(10+i);run('mapSetStatus("cx_big",__k,(i=>1)(0))');}
    run('getMapDaily("cx_big")');run('mapDailyMissing("cx_big",getMapDaily("cx_big"),2)');run('buildMapStudyText("cx_big",true)');
    assert.strictEqual(calls,0,'no flat materialization');
    // המודל עצמו קטן: ספר אחד = רשומה אחת
    assert.strictEqual(run('getTrackModel("cx_big").books.length'),1);
    // סימון 0→1→2→0
    const s=k=>run(`(mapData.cx_big.progress[${JSON.stringify(k)}]||0)`);
    const cyc=[];for(let i=0;i<4;i++){const cur=s('גדול_7'),nx=(cur+1)%3;ctx.__v=nx;run('mapSetStatus("cx_big","גדול_7",__v)');cyc.push(s('גדול_7'));}
    assert.deepStrictEqual(cyc,[1,2,0,1]);
  });
  test('map view windowing: DOM cells bounded by MAP_PAGE_SIZE (1k/10k/100k units) and toggle updates only affected cells',()=>{
    const m=html.match(/const MAP_PAGE_SIZE=(\d+)/);assert(m);const PAGE=+m[1];assert(PAGE<=500);
    // מנוע DOM מינימלי
    function el(){const cls=new Set();return{children:[],dataset:{},style:{},className:'',_ops:0,
      classList:{add(...c){this._o._ops++;c.forEach(x=>cls.add(x));},remove(...c){this._o._ops++;c.forEach(x=>cls.delete(x));},contains:x=>cls.has(x),_set:cls},
      appendChild(c){if(c._frag)this.children.push(...c.children);else this.children.push(c);},setAttribute(){},set innerHTML(v){this.children=[];this._h=v;},get innerHTML(){return this._h||'';},addEventListener(){},textContent:''};}
    const ids={};const mk=()=>{const e=el();e.classList._o=e;return e;};
    const doc={getElementById:i=>ids[i]||(ids[i]=mk()),createElement:()=>{const e=mk();return e;},createDocumentFragment:()=>{const e=mk();e._frag=true;return e;}};
    for(const units of [1000,10000,100000]){
      const {ctx,run}=mkCore({document:doc,currentScreen:'map',intToGematria:String,cxUnitPlural:x=>x,formatDate:x=>x,localDateStr:d=>'x'});
      const lines=indexSrc;
      // מחלצים את קוד התצוגה של המפה (בלי הרישום ל-DOM בטעינה)
      const a=lines.indexOf('const MAP_PAGE_SIZE'),b=lines.indexOf('(function(){const g=document.getElementById(\'map-grid\')');
      Object.assign(ctx,{mapCurrentItem:{},getMapDB:t=>({[ctx.getCxBook(t).name]:{[ctx.getCxBook(t).name]:ctx.getCxBook(t).total}}),renderMap(){}});
      vm.runInContext(lines.slice(a,b),ctx);
      const bk={id:'cx_v',name:'ספר',total:units,titles:null,setup_date:'2026-01-01',pace:2,defer_days:0,holding_point:{name:'ספר',idx:1},progress:{}};
      ctx.__b=bk;run('mapData={active_tracks:[],current_track:"cx_v",custom_books:[__b],grid_view:"circle"};rebuildCustomRefs();');
      run('renderMapGrid("cx_v")');
      const grid=doc.getElementById('map-grid');
      assert(grid.children.length<=PAGE,'live cells '+grid.children.length+' for '+units);
      const before=grid.children.map(c=>c);
      ctx.__k='ספר_3';run('mapSetStatus("cx_v","ספר_3",1)');
      const opsBefore=grid.children.map(c=>c._ops);
      run('syncMapView("cx_v")');
      assert.strictEqual(grid.children.length,Math.min(units,PAGE),'DOM not rebuilt');
      assert(grid.children.every((c,i)=>c===before[i]),'same nodes after sync');
      const touched=grid.children.filter((c,i)=>c._ops!==opsBefore[i]).length;
      assert(touched<=3,'only the changed cell(s) touched: '+touched);
    }
  });

  // ── T12: תזמון התראות על ידי הפרשים ──
  const MID=()=>{const d=new Date();d.setHours(12,0,0,0);return d;};
  function setReminders(core,list,more){core.ctx.__s={showMap:true,excludeFriday:false,excludeShabbat:false,reminders:list,autoTrackReminders:false,autoTrackTime:'20:00',...more};core.run('settings=__s;');}
  const rem=(id,over)=>({id,label:'תזכורת '+id,time:'20:00',repeat:'daily',weekday:0,enabled:true,includeStudy:false,target:'',...over});
  test('reminders: startup reconcile twice -> second run makes no cancelAll/schedule; edit one touches only its slots; disable removes',async()=>{
    const c=mkCore();setReminders(c,[rem('a'),rem('b',{repeat:'weekly',weekday:2}),rem('c',{time:'07:30'})]);
    const s1=await c.run('scheduleAllReminders()').then(()=>c.run('0'));
    const first=c.bridge.scheduled.size;assert(first>=14+14+8-2,'initial slots '+first);
    c.bridge.calls.length=0;
    const before=new Map(c.bridge.scheduled);
    await c.run('scheduleAllReminders()');
    const m=c.bridge.calls.filter(x=>x.startsWith('notifications.'));
    assert.deepStrictEqual(m,[],'no notification RPCs when nothing changed: '+m.join(','));
    // עריכת תזכורת אחת
    setReminders(c,[rem('a'),rem('b',{repeat:'weekly',weekday:2}),rem('c',{time:'07:30',label:'שונה'})]);
    c.bridge.calls.length=0;await c.run('scheduleAllReminders()');
    const sch=c.bridge.calls.filter(x=>x==='notifications.scheduleSystem').length,can=c.bridge.calls.filter(x=>x==='notifications.cancel'||x==='notifications.cancelAll').length;
    assert(sch>=13&&sch<=14,'only c rescheduled: '+sch);assert.strictEqual(can,0,'replace does not cancel others');
    for(const [id,v] of c.bridge.scheduled)if(!v.body.includes('שונה')&&before.get(id)&&v.body!==before.get(id).body)assert.fail('other reminder rewritten');
    // כיבוי
    setReminders(c,[rem('a'),rem('b',{repeat:'weekly',weekday:2}),rem('c',{time:'07:30',label:'שונה',enabled:false})]);
    c.bridge.calls.length=0;await c.run('scheduleAllReminders()');
    assert(![...c.bridge.scheduled.values()].some(v=>v.body.includes('שונה')),'disabled reminder cancelled');
    assert.strictEqual(c.bridge.calls.filter(x=>x==='notifications.scheduleSystem').length,0);
  });
  test('reminders: two instances racing produce no duplicates (deterministic ids) and lose nothing; failures retry; pool bounded',async()=>{
    const a=mkCore(),b=mkCore();
    b.bridge.store=a.bridge.store;
    // אחסון משותף + תור התראות משותף
    const shared=a.bridge;
    const sharedCall=shared.call.bind(shared);
    const ctxB=vm.createContext({});void ctxB;
    b.bridge.call=sharedCall;b.bridge.scheduled=shared.scheduled;b.bridge.store=shared.store;
    const list=[rem('a'),rem('b',{time:'06:00'}),rem('w',{repeat:'weekly',weekday:4})];
    setReminders(a,list);setReminders(b,list);
    await Promise.all([a.run('scheduleAllReminders()'),b.run('scheduleAllReminders()')]);
    const ids=[...shared.scheduled.keys()];assert.strictEqual(new Set(ids).size,ids.length);
    const keys=new Set([...shared.scheduled.values()].map(v=>v.scheduledTime+'|'+v.body));
    assert.strictEqual(keys.size,shared.scheduled.size,'no duplicate occurrences');
    assert(shared.scheduled.size>=14+14+8-3);
    // כשל זמני בתזמון: לא נרשם, ומתוזמן בריצה הבאה
    const c=mkCore();setReminders(c,[rem('x')]);
    let peak=0,cur=0;const orig=c.bridge.call;
    c.bridge.call=async(m,p)=>{if(m==='notifications.scheduleSystem'){cur++;peak=Math.max(peak,cur);await new Promise(r=>setTimeout(r,1));cur--;}return orig(m,p);};
    c.bridge.failSchedule=new Set();
    await c.run('scheduleAllReminders()');assert(peak<=4,'RPC fanout bounded: '+peak);
    const n0=c.bridge.scheduled.size;
    // מוחקים תזמון אחד "מצד המארח" ושוברים אותו: ריצה חוזרת מחזירה רק מה שחסר רק אם המצב חסר/ישן; כאן המצב שמור, לכן אין ניסיון חוזר (ריפוי מלא כל 24 שעות)
    assert(n0>=13);
    // ריפוי עצמי: מצב ישן מ-24 שעות => בנייה מלאה מחדש
    const st=JSON.parse(c.bridge.store.get('mlr_sched_v1'));st.fullAt=new Date(Date.now()-25*3600e3).toISOString();c.bridge.store.set('mlr_sched_v1',JSON.stringify(st));
    c.bridge.calls.length=0;await c.run('scheduleAllReminders()');
    assert(c.bridge.calls.includes('notifications.cancelAll'),'full rebuild after 24h');assert.strictEqual(c.bridge.scheduled.size,n0);
    // כשל בתזמון של slot אחד
    const d=mkCore();setReminders(d,[rem('y')]);
    await d.run('scheduleAllReminders()');const one=[...d.bridge.scheduled.keys()][0];
    d.bridge.scheduled.delete(one);const sch=JSON.parse(d.bridge.store.get('mlr_sched_v1'));
    for(const k in sch.slots)if(sch.slots[k].id===one)delete sch.slots[k];d.bridge.store.set('mlr_sched_v1',JSON.stringify(sch));
    d.bridge.failSchedule=new Set([one]);await d.run('scheduleAllReminders()');
    assert(!d.bridge.scheduled.has(one));
    d.bridge.failSchedule=new Set();await d.run('scheduleAllReminders()');
    assert(d.bridge.scheduled.has(one),'failed slot retried on next run');
  });
  test('reminders: future-date quota uses the notification date, not "today"; excluded days; timezone-independent local dates',async()=>{
    const c=mkCore();
    const today=new Date();today.setHours(0,0,0,0);const ds=x=>x.toISOString?`${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`:x;
    const b={id:'cx_f',name:'ספר',total:200,titles:null,setup_date:ds(today),pace:1,defer_days:0,holding_point:{name:'ספר',idx:1},progress:{}};
    c.ctx.__b=b;c.run('mapData={active_tracks:[],custom_books:[__b]};rebuildCustomRefs();plans=[];');
    const d3=new Date(MID());d3.setDate(d3.getDate()+3);
    const t0=c.run('buildMapStudyText("cx_f",false)'),t3=c.ctx.buildMapStudyText('cx_f',false,d3);
    assert.notStrictEqual(t0,t3,'future text differs from today');
    assert(/\(\+3\)/.test(t3),'cumulative range up to day+3: '+t3);
    // התזכורת בעוד 3 ימים מכילה את המכסה של אותו יום
    setReminders(c,[rem('s',{includeStudy:true,target:'map:cx_f'})]);
    const slots=c.run('[...desiredReminderSlots(new Date()).values()]');
    const texts=slots.map(s=>s.body);assert(new Set(texts).size>=slots.length-1,'bodies differ per date: '+texts.slice(0,3).join('|'));
    // לא נדרש skip כשכל היום נלמד: מסמנים יום 1 ואז מתכנן — אין אובדן תזכורות עתידיות
    ['ספר_1'].forEach(k=>{c.ctx.__k=k;c.run('mapSetStatus("cx_f",__k,2)');});
    const slots2=c.run('[...desiredReminderSlots(new Date()).values()]');assert(slots2.length>=slots.length-1);
  });

  // ── T11/T18: שמירה מסודרת ──
  test('queueSave: one write at a time, coalesces, always writes latest, reports failure and recovers',async()=>{
    const c=mkCore();let inflight=0,max=0,writes=[];
    const orig=c.bridge.call;
    c.bridge.call=async(m,p)=>{if(m==='storage.set'&&p.key==='k'){inflight++;max=Math.max(max,inflight);await new Promise(r=>setTimeout(r,3));inflight--;writes.push(p.value.n);if(p.value.n===99&&c.bridge.failSet)throw new Error('x');}return orig(m,p);};
    c.ctx.__v={n:0};
    const ps=[];for(let i=1;i<=20;i++){c.ctx.__v.n=i;ps.push(c.run('queueSave("k",()=>__v)'));}
    const res=await Promise.all(ps);
    assert.strictEqual(max,1,'single in-flight write');assert(writes.length<=3,'coalesced '+writes.length);assert.strictEqual(writes[writes.length-1],20);assert(res.every(x=>x===true));
    c.bridge.failSet=false;c.ctx.__v.n=99;
    const orig2=c.bridge.call;let failNext=true;
    c.bridge.call=async(m,p)=>{if(m==='storage.set'&&p.key==='k'&&failNext){failNext=false;throw new Error('down');}return orig2(m,p);};
    assert.strictEqual(await c.run('queueSave("k",()=>__v)'),false,'failure reported, not success');
    assert.strictEqual(await c.run('queueSave("k",()=>__v)'),true,'recovers on next save');
    assert.strictEqual(JSON.parse(c.bridge.store.get('k')).n,99);
  });
  test('export is canonical: custom-book aliases are not duplicated; old backups with aliases still load',()=>{
    const c=mkCore();const b={id:'cx_1',name:'ס',total:3,progress:{}};
    c.ctx.__b=b;c.run('mapData={active_tracks:[],custom_books:[__b]};rebuildCustomRefs();');
    assert(c.run('Object.keys(mapData).includes("cx_1")'),'runtime alias exists');
    const snap=c.run('canonicalMap()');assert(!('cx_1' in snap));assert.strictEqual(snap.custom_books.length,1);
    assert(/mapData:canonicalMap\(\)/.test(indexSrc),'exportData uses the canonical snapshot');
  });

  // ── T02/T03: רקע קל, שחזור וטיימרים פעילים ──
  test('background: loads only settings when no reminder needs study data; always signals backgroundDone',async()=>{
    const c=mkCore();c.bridge.store.set('mlr_settings_v1',JSON.stringify({reminders:[{id:'a',label:'x',time:'20:00',repeat:'daily',enabled:true,includeStudy:false}]}));
    c.bridge.store.set('mlr_timer_v1',JSON.stringify({sessions:new Array(10).fill({})}));
    await c.run('runBackgroundWork()');
    const gets=c.bridge.calls.filter(x=>x==='storage.get').length;
    assert(c.bridge.calls.includes('plugin.backgroundDone'));
    assert(!c.bridge.calls.includes('library.getBookToc')&&!c.bridge.calls.includes('library.getTree'));
    // סדר: הגדרות -> (אין צורך בתוכניות/מפה/טיימר)
    const keysRead=[];const o=c.bridge.call;c.bridge.call=async(m,p)=>{if(m==='storage.get')keysRead.push(p.key);return o(m,p);};
    await c.run('runBackgroundWork()');
    assert(!keysRead.includes('mlr_timer_v1'),'timer history never loaded in background');
    assert(!keysRead.includes('mlr_plans_v1')&&!keysRead.includes('mlr_map_v1'),'plans/map not loaded without includeStudy: '+keysRead);
    assert(gets>0);
    // עם includeStudy נטענים תוכניות ומפה בלבד
    c.bridge.store.set('mlr_settings_v1',JSON.stringify({reminders:[{id:'a',label:'x',time:'20:00',repeat:'daily',enabled:true,includeStudy:true}]}));
    keysRead.length=0;await c.run('runBackgroundWork()');
    assert(keysRead.includes('mlr_plans_v1')&&keysRead.includes('mlr_map_v1')&&!keysRead.includes('mlr_timer_v1'));
    // גם כשהעבודה נכשלת בתוך הפונקציה — backgroundDone נקרא
    const d=mkCore();d.bridge.call=async m=>{if(m==='plugin.backgroundDone')d.bridge.done=true;if(m==='storage.get')throw new Error('x');return{success:true};};
    await d.run('runBackgroundWork()');assert(d.bridge.done,'backgroundDone even on errors');
  });
  test('packaging: manifest declares background entry, files exist, core.js is loaded by both pages, no duplicate top-level declarations',()=>{
    const man=JSON.parse(fs.readFileSync(path.join(SRC,'manifest.json'),'utf8').replace(/^﻿/,''));
    assert.strictEqual(man.contributes.background.entrypoint,'background.html');
    assert(man.contributes.startup.activationEvents.includes('app.startup'),'startup kept');
    assert(man.permissions.includes('app.run_on_startup'));
    assert(!man.headless,'plugin has UI; not headless');
    for(const f of ['background.html','core.js','index.html'])assert(fs.existsSync(path.join(SRC,f)),f);
    const bg=fs.readFileSync(path.join(SRC,'background.html'),'utf8');
    assert(/<script src="core\.js">/.test(bg));assert(!/index\.html|pdf\.min|i18n|Rubik/.test(bg.replace(/<!--[\s\S]*?-->/g,'')),'background page is lightweight');
    assert(/<script src="core\.js">/.test(html));
    assert(html.indexOf('src="core.js"')<html.indexOf('<script>'),'core before inline script');
    const decl=s=>[...s.matchAll(/^(?:async function|function|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)].map(m=>m[1]);
    const a=new Set(decl(coreSrc)),dup=decl(indexSrc).filter(n=>a.has(n));
    assert.deepStrictEqual(dup,[],'declared in both core.js and index.html: '+dup);
    assert(!/getFlatList|getMapCurrentIndices/.test(indexSrc),'index no longer flattens map tracks');
    assert(/min\w*AppVersion/.test(JSON.stringify(man)));
  });
  test('active timers survive WebView eviction: restore from storage, no double count via runId, long gap not trusted',async()=>{
    const store={v:1,main:{runId:'r1',topicId:'t1',topicName:'ש"ס',running:true,startTime:Date.now()-120000,elapsed:30},parallel:[{id:'p1',runId:'p1',topicId:'t2',topicName:'נ"ך',running:false,startTime:null,elapsed:50},{id:'p2',runId:'p2',topicId:'t3',topicName:'x',running:true,startTime:Date.now()-13*3600e3,elapsed:10}]};
    const mk=(sessions)=>{
      let saved=[];
      const c=vm.createContext({Date,Math,Set,Promise,uid:()=>'u'+Math.random(),timerData:{sessions},timerState:{running:false,topicId:null,topicName:'',startTime:null,elapsed:0,intervalId:null},parallelTimers:[],
        syncTimerButtons(){},renderParallelTimers(){},syncTicker(){},queueSave:(k,f)=>{saved.push(f());return Promise.resolve(true);},
        Otzaria:{call:async()=>({success:true,data:store})}});
      vm.runInContext("const KEY_ACTIVE='mlr_active_v1',ACTIVE_MAX_GAP_MS=12*3600*1000;"+extractFn('_activeSnapshot')+'function persistActive(){return queueSave(KEY_ACTIVE,_activeSnapshot);}'+extractFn('restoreActiveTimers'),c);
      return{c,saved};
    };
    let {c,saved}=mk([]);await c.restoreActiveTimers();
    assert.strictEqual(vm.runInContext('timerState.running',c),true);
    const el=vm.runInContext('timerState.elapsed',c);assert.strictEqual(el,30);
    assert.strictEqual(vm.runInContext('parallelTimers.length',c),2);
    assert.strictEqual(vm.runInContext('parallelTimers[1].running',c),false,'gap > 12h: running segment dropped');assert.strictEqual(vm.runInContext('parallelTimers[1].elapsed',c),10,'banked time kept');
    ({c,saved}=mk([{id:'s',runId:'r1',durationSec:150},{id:'s2',runId:'p1',durationSec:50}]));await c.restoreActiveTimers();
    assert.strictEqual(vm.runInContext('timerState.running',c),false,'already-saved run not restored (no double count)');
    assert.strictEqual(vm.runInContext('parallelTimers.length',c),1);
    assert(saved.length>=1,'normalized state persisted');
  });
  test('suspend/resume: ticker stops on suspend, restarts once on resume (no duplicate intervals); restore state guarded by host version and failure',async()=>{
    let live=0,n=0;const ids=new Set();
    const c=vm.createContext({document:{hidden:false,querySelector:()=>null},Date,Math,Promise,setTimeout,clearTimeout,parallelTimers:[],timerState:{running:true,elapsed:0,startTime:Date.now()},currentScreen:'timer',currentTimerTab:'entry',_cxSearchTimer:null,_cxSearchGen:0,_catSearchTimers:{},_catSearchGen:{},
      todayStr:()=>'2026-11-29',goScreen(){},uiTick(){},mapData:{current_track:'shas',active_tracks:[]},mapCurrentItem:{},_mapView:null,graphMode:'day',
      setInterval:f=>{n++;live++;ids.add(n);return n;},clearInterval:id=>{if(ids.delete(id))live--;},
      Otzaria:{call:async(m)=>{c.__calls.push(m);if(c.__fail)throw new Error('old host');return{success:true};}}});
    c.__calls=[];
    vm.runInContext('let _uiTickId=null,_tickDay="";'+
      'function _anyTimerRunning(){return timerState.running||parallelTimers.some(p=>p.running);}'+
      'function _tickVisible(){return !_suspended&&!document.hidden&&(currentScreen==="timer"||currentScreen==="home");}'+
      extractFn('syncTicker')+
      'let _suspended=false,_viewDay=todayStr(),_restoreOk=null,_rsTimer=null,_rsFail=0,_hostVer="";'+
      extractFn('_verGE')+extractFn('_uiSnapshot')+extractFn('_doSaveRestore')+extractFn('saveRestoreState')+extractFn('onSuspended')+extractFn('onResumed'),c);
    vm.runInContext('syncTicker()',c);assert.strictEqual(live,1);
    vm.runInContext('onSuspended()',c);assert.strictEqual(live,0,'ticker stopped on suspend');
    await new Promise(r=>setTimeout(r,10));assert(c.__calls.includes('plugin.setRestoreState'),'state flushed on suspend');
    vm.runInContext('onResumed();onResumed();',c);assert.strictEqual(live,1,'exactly one ticker after repeated resume');
    assert.strictEqual(vm.runInContext('_verGE("0.9.98.1","0.9.98.1")&&_verGE("0.9.99","0.9.98.1")&&!_verGE("0.9.98","0.9.98.1")&&!_verGE("0.9.97","0.9.98.1")',c),true);
    // כשל שמירה (מארח ישן): אחרי ניסיונות מועטים מפסיקים לנסות
    c.__fail=true;c.__calls.length=0;
    vm.runInContext('_restoreOk=null;_rsFail=0;',c);
    for(let i=0;i<6;i++){await vm.runInContext('saveRestoreState(true)',c);}
    assert(c.__calls.length<=3,'stops retrying after failures: '+c.__calls.length);
    assert.strictEqual(vm.runInContext('_restoreOk',c),false);
  });

  // ── T16: i18n observer ──
  test('i18n observer: batches mutations across callbacks before one frame, handles characterData/attribute on element only, init idempotent',()=>{
    const src=fs.readFileSync(path.join(SRC,'i18n','i18n.js'),'utf8');
    let moCb=null,frames=[],scans={tree:0,attrs:0};
    const mkText=(v,parent)=>({nodeType:3,nodeValue:v,parentElement:parent,isConnected:true});
    const root={nodeType:1,tagName:'DIV',hasAttribute:()=>false,isConnected:true,contains(n){return n===this||(this.kids||[]).includes(n);},querySelectorAll(){scans.attrs++;return[];},closest(){return null;},getAttribute:a=>a==='title'?'שלום':null,setAttribute(a,v){this.attr=v;},_a:{title:1}};
    root.hasAttribute=a=>!!root._a[a];
    const t1=mkText('שלום',root),t2=mkText('תודה',root);
    const doc={body:{classList:{toggle(){}},querySelectorAll:()=>[],observe(){}},documentElement:{},createTreeWalker(){scans.tree++;let i=0;const arr=[];return{nextNode:()=>arr[i++]||null};},addEventListener(){},querySelectorAll(){return[];}};
    const g={TRANSLATIONS:{en:{'שלום':'Hello','תודה':'Thanks'}},MutationObserver:function(cb){moCb=cb;this.observe=()=>{};this.disconnect=()=>{};},requestAnimationFrame:f=>frames.push(f),Otzaria:null,document:doc,NodeFilter:{SHOW_TEXT:4}};
    g.window=g;const sb=vm.createContext({...g,document:doc,window:g,requestAnimationFrame:g.requestAnimationFrame,setTimeout:()=>0,setInterval:()=>0,clearInterval(){},NodeFilter:g.NodeFilter,MutationObserver:g.MutationObserver});
    vm.runInContext(src,sb);
    sb.window.I18n.setLanguage('en','ltr');
    const baseTree=scans.tree;
    // שתי אצוות לפני אותו פריים — שתיהן מטופלות
    moCb([{type:'characterData',target:t1}]);moCb([{type:'characterData',target:t2}]);
    assert.strictEqual(frames.length,1,'one frame scheduled for both batches');
    frames.shift()();
    assert.strictEqual(t1.nodeValue,'Hello');assert.strictEqual(t2.nodeValue,'Thanks');
    assert.strictEqual(scans.tree,baseTree,'characterData does not trigger subtree scan');
    // שינוי אטריביוט: בלי סריקת הורה
    const a0=scans.attrs;moCb([{type:'attributes',target:root}]);frames.shift()();
    assert.strictEqual(root.attr,'Hello');assert.strictEqual(scans.attrs,a0,'attribute change does not query the subtree');
    // init חוזר לא מוסיף מאזינים כפולים
    let onCalls=0;sb.window.Otzaria={on(){onCalls++;},call:()=>Promise.resolve({})};
    sb.window.I18n.init({app:{language:'en'}});sb.window.I18n.init({app:{language:'en'}});
    assert.strictEqual(onCalls,1,'settings listener registered once');
  });
};
