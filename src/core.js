/* ═══════════════════════════════════════════════════════════════════════════
   core.js — לוגיקה משותפת לממשק (index.html) ולמופע הרקע (background.html)
   ───────────────────────────────────────────────────────────────────────────
   סקריפט רגיל (לא מודול) — נטען כך בכל הפלטפורמות. אין כאן DOM.
   מכיל: מצב ונתונים, שמירה מסודרת, תאריכים, מודל מפה קומפקטי, בניית טקסט
   לימוד, ותזמון תזכורות מתואם (הפרשים + בעלות בין מופעים).
   ═══════════════════════════════════════════════════════════════════════════ */

// ════ DATA ════
const KEY_PLANS='mlr_plans_v1', KEY_MAP='mlr_map_v1', KEY_TIMER='mlr_timer_v1', KEY_SETTINGS='mlr_settings_v1', KEY_STARTUP_FIRED='mlr_startup_fired_v1';
let plans=[], mapData={active_tracks:[],current_track:'shas',shas:null,nach:null,mishna:null,grid_view:'circle'};
let settings={showMap:true,dateFormat:'hebrew',excludeFriday:false,excludeShabbat:false,reminders:[],autoTrackReminders:false,autoTrackTime:'20:00',tocTitles:'auto'};

// ── שמירה מסודרת: כתיבה אחת בכל רגע לכל מפתח, איגוד עדכונים, וטיפול בכשל ──
// הערך נקרא בזמן הכתיבה (getValue) ולכן תמיד נשמר המצב האחרון; מי שמחכה מקבל true רק אחרי כתיבה מוצלחת שכוללת את השינוי שלו.
const _saveState={};
function _notifySaveFailure(key){
  const s=_saveState[key],now=Date.now();
  if(s.lastWarn&&now-s.lastWarn<30000)return;
  s.lastWarn=now;
  try{Otzaria.call('notifications.showInApp',{message:'שמירת הנתונים נכשלה — נסה שוב (השינוי עדיין בזיכרון)',type:'error'});}catch(e){}
}
function queueSave(key,getValue){
  const s=_saveState[key]||(_saveState[key]={running:false,dirty:false,waiters:[],lastWarn:0,writes:0,failed:false});
  return new Promise(resolve=>{
    s.waiters.push(resolve);s.dirty=true;
    if(s.running)return;
    s.running=true;
    (async()=>{
      try{
        while(s.dirty){
          s.dirty=false;
          const ws=s.waiters;s.waiters=[];
          let ok=false;
          try{const r=await Otzaria.call('storage.set',{key,value:getValue()});ok=!(r&&r.success===false);s.writes++;}catch(e){ok=false;}
          s.failed=!ok;
          if(!ok)_notifySaveFailure(key);
          ws.forEach(w=>w(ok));
        }
      }finally{s.running=false;}
    })();
  });
}
function canonicalMap(){const clean={};for(const k in mapData)if(!isCustomTrack(k))clean[k]=mapData[k];return clean;}
function savePlans(){return queueSave(KEY_PLANS,()=>plans);}
function saveMap(){return queueSave(KEY_MAP,canonicalMap);}
function saveSettings(){return queueSave(KEY_SETTINGS,()=>settings);}
async function loadSettings(){try{const r=await Otzaria.call('storage.get',{key:KEY_SETTINGS});if(r.success&&r.data)settings={...settings,...r.data};}catch(e){}}
async function loadPlans(){try{const r=await Otzaria.call('storage.get',{key:KEY_PLANS});if(r.success&&r.data)plans=r.data;}catch(e){}}
async function loadMapData(){try{const r=await Otzaria.call('storage.get',{key:KEY_MAP});if(r.success&&r.data){mapData=r.data;if(!mapData.custom_books)mapData.custom_books=[];rebuildCustomRefs();}}catch(e){}}

// ════ UTILS ════
function uid(){return Date.now().toString(36)+Math.random().toString(36).slice(2,6);}
function todayStr(){const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');}
function localDateStr(d){return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');}
function daysBetween(a,b){return Math.round((new Date(b).setHours(0,0,0,0)-new Date(a).setHours(0,0,0,0))/86400000);}
function isExcludedDay(dayNum){return(settings.excludeFriday&&dayNum===5)||(settings.excludeShabbat&&dayNum===6);}
function getEffectiveStudyOffset(startDate,toDate){
  if(!settings.excludeFriday&&!settings.excludeShabbat)return daysBetween(startDate,toDate);
  // ספירה בלי לולאה לאורך כל התקופה: שבועות שלמים + שארית של עד 6 ימים. חשבון UTC על תאריך קלנדרי — חסין ל-DST.
  const sp=startDate.split('-'),ep=toDate.split('-');
  const sUtc=Date.UTC(+sp[0],+sp[1]-1,+sp[2]),eUtc=Date.UTC(+ep[0],+ep[1]-1,+ep[2]);
  const days=Math.round((eUtc-sUtc)/86400000)+1;
  if(days<=0)return -1;
  const perWeek=7-((settings.excludeFriday?1:0)+(settings.excludeShabbat?1:0));
  let count=Math.floor(days/7)*perWeek;
  const startDow=new Date(sUtc).getUTCDay();
  for(let i=0,r=days%7;i<r;i++){if(!isExcludedDay((startDow+i)%7))count++;}
  return count-1;
}
function intToGematria(num){
  if(num<=0)return num.toString();
  const vals=[[400,'ת'],[300,'ש'],[200,'ר'],[100,'ק'],[90,'צ'],[80,'פ'],[70,'ע'],[60,'ס'],[50,'נ'],[40,'מ'],[30,'ל'],[20,'כ'],[10,'י'],[9,'ט'],[8,'ח'],[7,'ז'],[6,'ו'],[5,'ה'],[4,'ד'],[3,'ג'],[2,'ב'],[1,'א']];
  if(num===15)return 'טו';if(num===16)return 'טז';
  let r='',n=num%1000;
  for(const[v,l]of vals)while(n>=v){if(n===15){r+='טו';n=0;}else if(n===16){r+='טז';n=0;}else{r+=l;n-=v;}}
  return r;
}
function unitLabel(ut,cu,n){const m={daf:['דף','דפים'],perek:['פרק','פרקים'],siman:['סימן','סימנים'],custom:[cu||'יחידה',cu||'יחידות']};const p=m[ut]||m.custom;return n===1?p[0]:p[1];}
function calcRangeForDay(plan,dayOffset){const base=(plan.startOffset||1)-1;const from=base+dayOffset*plan.daily+1;const to=Math.min(base+(dayOffset+1)*plan.daily,plan.total);return{from,to};}

// ════ MAP DATABASES ════
const SHAS_DB={"זרעים":{"ברכות":64},"מועד":{"שבת":157,"עירובין":105,"פסחים":121,"ראש השנה":35,"יומא":88,"סוכה":56,"ביצה":40,"תענית":31,"מגילה":32,"מועד קטן":29,"חגיגה":27},"נשים":{"יבמות":122,"כתובות":112,"נדרים":91,"נזיר":66,"סוטה":49,"גיטין":90,"קידושין":82},"נזיקין":{"בבא קמא":119,"בבא מציעא":119,"בבא בתרא":176,"סנהדרין":113,"מכות":24,"שבועות":49,"עבודה זרה":76,"הוריות":14},"קדשים":{"זבחים":120,"מנחות":110,"חולין":142,"בכורות":61,"ערכין":34,"תמורה":34,"כריתות":28,"מעילה":22,"תמיד":33},"טהרות":{"נידה":73}};
const NACH_DB={"נביאים":{"יהושע":24,"שופטים":21,"שמואל א":31,"שמואל ב":24,"מלכים א":22,"מלכים ב":25,"ישעיהו":66,"ירמיהו":52,"יחזקאל":48},"תרי עשר":{"הושע":14,"יואל":4,"עמוס":9,"עובדיה":1,"יונה":4,"מיכה":7,"נחום":3,"חבקוק":3,"צפניה":3,"חגי":2,"זכריה":14,"מלאכי":3},"כתובים":{"תהילים":150,"משלי":31,"איוב":42,"שיר השירים":8,"רות":4,"איכה":5,"קהלת":12,"אסתר":10,"דניאל":12,"עזרא":10,"נחמיה":13,"דברי הימים א":29,"דברי הימים ב":36}};
const MISHNA_DB={"זרעים":{"ברכות":9,"פאה":8,"דמאי":7,"כלאיים":9,"שביעית":10,"תרומות":11,"מעשרות":5,"מעשר שני":5,"חלה":4,"ערלה":3,"ביכורים":3},"מועד":{"שבת":24,"עירובין":10,"פסחים":10,"שקלים":8,"יומא":8,"סוכה":5,"ביצה":5,"ראש השנה":4,"תענית":4,"מגילה":4,"מועד קטן":3,"חגיגה":3},"נשים":{"יבמות":16,"כתובות":13,"נדרים":11,"נזיר":9,"סוטה":9,"גיטין":9,"קידושין":4},"נזיקין":{"בבא קמא":10,"בבא מציעא":10,"בבא בתרא":10,"סנהדרין":11,"מכות":3,"שבועות":8,"עדיות":8,"עבודה זרה":5,"אבות":5,"הוריות":3},"קדשים":{"זבחים":13,"מנחות":13,"חולין":12,"בכורות":9,"ערכין":9,"תמורה":7,"כריתות":6,"מעילה":6,"תמיד":7,"מידות":5,"קינים":3},"טהרות":{"כלים":30,"אהלות":18,"נגעים":14,"פרה":12,"טהרות":10,"מקואות":10,"נידה":10,"מכשירין":6,"זבים":5,"טבול יום":4,"ידיים":4,"עוקצין":3}};
function isCustomTrack(t){return!!(t&&t.startsWith('cx_'));}
function getCxBook(t){return(mapData.custom_books||[]).find(b=>b.id===t)||null;}
function rebuildCustomRefs(){(mapData.custom_books||[]).forEach(b=>{mapData[b.id]=b;});}
function isCxCategory(b){return!!(b&&Array.isArray(b.books));}

// ════ מודל מפה קומפקטי ════
// מסלול = רשימת ספרים עם offset/count/first — בלי אובייקט לכל יחידה. יחידה מיוצרת רק כשמציגים אותה (trackItemAt).
// הסטטוסים (0/1/2) נשמרים במערך בייטים אחד לכל מסלול ומתעדכנים נקודתית בסימון.
const _builtinModels={},_cxModels=new Map();
function _mkModel(books){
  const byName=new Map();let off=0;
  const bs=books.map(b=>{const o={seder:b.seder,name:b.name,offset:off,count:b.count,first:b.first,titles:b.titles||null};off+=b.count;if(!byName.has(b.name))byName.set(b.name,o);return o;});
  return{len:off,books:bs,byName};
}
function _builtinModel(t){
  let m=_builtinModels[t];if(m)return m;
  const db=t==='shas'?SHAS_DB:t==='nach'?NACH_DB:t==='mishna'?MISHNA_DB:null;if(!db)return null;
  const first=t==='shas'?2:1,books=[];
  for(const s in db)for(const n in db[s])books.push({seder:s,name:n,count:Math.max(0,db[s][n]-first+1),first});
  return(_builtinModels[t]=_mkModel(books));
}
function _cxSubs(b){return isCxCategory(b)?(b.books||[]):[b];}
function _cxModelValid(e,b){
  const subs=_cxSubs(b);if(e.subs.length!==subs.length||e.seder!==b.name)return false;
  for(let i=0;i<subs.length;i++){const s=subs[i],c=e.subs[i];if(s.name!==c.name||s.total!==c.total||s.titles!==c.titles)return false;}
  return true;
}
function getTrackModel(t){
  if(t==='shas'||t==='nach'||t==='mishna')return _builtinModel(t);
  const b=getCxBook(t);if(!b)return null;
  const e=_cxModels.get(t);
  if(e&&e.ref===b&&_cxModelValid(e,b))return e.model;
  const subs=_cxSubs(b).map(s=>({name:s.name,total:s.total,titles:s.titles}));
  const model=_mkModel(subs.map(s=>({seder:b.name,name:s.name,count:Math.max(0,s.total|0),first:1,titles:s.titles})));
  _cxModels.set(t,{ref:b,seder:b.name,subs,model});
  if(_cxModels.size>(mapData.custom_books||[]).length+8){const live=new Set((mapData.custom_books||[]).map(x=>x.id));for(const k of [..._cxModels.keys()])if(!live.has(k))_cxModels.delete(k);}
  return model;
}
function trackLen(t){const m=getTrackModel(t);return m?m.len:0;}
function _bookAt(m,i){let lo=0,hi=m.books.length-1;while(lo<hi){const mid=(lo+hi+1)>>1;if(m.books[mid].offset<=i)lo=mid;else hi=mid-1;}return m.books[lo];}
function trackItemAt(t,i,m){
  m=m||getTrackModel(t);if(!m||i<0||i>=m.len)return null;
  const b=_bookAt(m,i),k=i-b.offset;
  return{seder:b.seder,name:b.name,idx:b.first+k,title:(b.titles&&b.titles[k])||''};
}
function trackKeyAt(t,i,m){m=m||getTrackModel(t);const b=_bookAt(m,i);return b.name+'_'+(b.first+i-b.offset);}
function trackFindIndex(t,name,idx){
  const m=getTrackModel(t);if(!m)return -1;
  const b=m.byName.get(name);if(!b||!(idx>=b.first&&idx<b.first+b.count))return -1;
  return b.offset+idx-b.first;
}
// תאימות לקוד הגדרה נדיר: מייצר מערך יחידות מלא (O(N)). לא לקרוא מנתיבים חמים.
function getFlatList(t){const m=getTrackModel(t);if(!m)return[];const out=new Array(m.len);for(let i=0;i<m.len;i++)out[i]=trackItemAt(t,i,m);return out;}
function mapItemKey(item){return `${item.name}_${item.idx}`;}

const _statusCache=new Map(),_EMPTY_PROG={};
function _parseKey(k){const p=k.lastIndexOf('_');return p<0?null:{name:k.slice(0,p),idx:+k.slice(p+1)};}
function getTrackStatus(t){
  const td=mapData[t],m=getTrackModel(t);if(!td||!m)return null;
  const prog=td.progress||_EMPTY_PROG;
  let e=_statusCache.get(t);
  if(e&&e.prog===prog&&e.model===m)return e;
  const st=new Uint8Array(m.len);let learned=0;
  for(const k in prog){
    const v=prog[k];if(v>0)learned++;
    const pk=_parseKey(k);if(!pk)continue;
    const b=m.byName.get(pk.name);if(!b||!(pk.idx>=b.first&&pk.idx<b.first+b.count))continue;
    st[b.offset+Math.floor(pk.idx)-b.first]=v===2?2:v>0?1:0;
  }
  e={prog,model:m,st,learned};_statusCache.set(t,e);
  return e;
}
// שינוי סטטוס יחידה בודדת: מעדכן את ההתקדמות ואת הסטטוס/המונים בלי בנייה מחדש
function mapSetStatus(track,key,val){
  const td=mapData[track];if(!td)return;
  const prog=td.progress=td.progress||{};
  const old=prog[key]||0;
  const e0=_statusCache.get(track),valid=e0&&e0.prog===prog&&e0.model===getTrackModel(track);
  if(!val)delete prog[key];else prog[key]=val;
  if(valid){
    if((old>0)!==(val>0))e0.learned+=val>0?1:-1;
    const pk=_parseKey(key),b=pk&&e0.model.byName.get(pk.name);
    if(b&&pk.idx>=b.first&&pk.idx<b.first+b.count)e0.st[b.offset+pk.idx-b.first]=val===2?2:val>0?1:0;
  }
}
// ספירת נלמד/הושלם בתוך ספר אחד (מעבר על טווח הבייטים של הספר בלבד)
function bookStats(track,name){
  const e=getTrackStatus(track);
  if(!e){const m0=getTrackModel(track),b0=m0&&m0.byName.get(name);return{total:b0?b0.count:0,learned:0,completed:0};}
  const b=e.model.byName.get(name);if(!b)return{total:0,learned:0,completed:0};
  let learned=0,completed=0;
  for(let i=b.offset,end=b.offset+b.count;i<end;i++){const v=e.st[i];if(v>0)learned++;if(v===2)completed++;}
  return{total:b.count,learned,completed};
}
function getMapAdjustedToday(when){let n=when?new Date(when):new Date();if(n.getHours()<4)n.setDate(n.getDate()-1);n.setHours(0,0,0,0);return n;}
function getMapEffectiveProgress(track,when){const td=mapData[track],setup=new Date(td.setup_date);setup.setHours(0,0,0,0);const today=getMapAdjustedToday(when),diff=Math.floor((today-setup)/86400000);return Math.floor((diff-(td.defer_days||0))*(td.pace||1));}
function getMapStartIdx(track){const hp=mapData[track].holding_point;return trackFindIndex(track,hp.name,hp.idx);}
// מכסת היום כתיאור קומפקטי: טווח רציף [lo,hi] + חובות (אינדקסים מוקדמים שלא סומנו). when = מועד (ברירת מחדל: עכשיו).
function getMapDaily(track,when){
  const m=getTrackModel(track),td=mapData[track];
  const d={lo:0,hi:-1,debts:[],count:0,model:m,startIdx:-1};
  if(!td||!m)return d;
  const startIdx=getMapStartIdx(track);d.startIdx=startIdx;if(startIdx===-1)return d;
  const days=getMapEffectiveProgress(track,when),len=m.len,mainCycle=len-startIdx;
  d.lo=startIdx;
  if(days<mainCycle){d.hi=days<0?startIdx-1:startIdx+days;}
  else{
    d.hi=len-1;const overflow=days-mainCycle+1,e=getTrackStatus(track);
    for(let i=0;i<startIdx&&d.debts.length<overflow;i++)if(!e.st[i])d.debts.push(i);
  }
  d.count=Math.max(0,d.hi-d.lo+1)+d.debts.length;
  return d;
}
function mapDailyHas(d,i){
  if(i>=d.lo&&i<=d.hi)return true;
  let lo=0,hi=d.debts.length-1;while(lo<=hi){const mid=(lo+hi)>>1,v=d.debts[mid];if(v===i)return true;if(v<i)lo=mid+1;else hi=mid-1;}
  return false;
}
// היחידות של היום שטרם סומנו: ספירה + עד limit הראשונות (בסדר: טווח ואז חובות)
function mapDailyMissing(track,d,limit){
  const e=getTrackStatus(track),first=[];let count=0;
  if(!e)return{count:0,first};
  for(let i=d.lo;i<=d.hi;i++)if(!e.st[i]){count++;if(first.length<limit)first.push(i);}
  for(const i of d.debts){count++;if(first.length<limit)first.push(i);}
  return{count,first};
}

// ════ STUDY TEXT ════
function buildStudyTextForDate(dateStr,onlyUndone=false,planId=''){
  if(!plans.length)return '';
  const parts=[];
  for(const p of plans){
    if(planId&&p.id!==planId)continue;
    if(onlyUndone&&p.done?.[dateStr])continue;
    const off=getEffectiveStudyOffset(p.startDate,dateStr);
    if(off<0)continue;
    const{from,to}=calcRangeForDay(p,off);
    if(from>p.total)continue;
    const ref=from===to?`${unitLabel(p.unitType,p.customUnit,1)} ${from}`:`${unitLabel(p.unitType,p.customUnit,2)} ${from}–${to}`;
    parts.push(`${p.book}: ${ref}`);
  }
  return parts.join(', ');
}
function mapTrackLabel(track){
  if(track==='shas')return 'ש"ס';
  if(track==='nach')return 'נ"ך';
  if(track==='mishna')return 'משנה';
  const b=getCxBook(track);return b?b.name:track;
}
function getStudyTargets(){
  const t=[];
  plans.forEach(p=>t.push({value:'plan:'+p.id,label:p.book,kind:'plan'}));
  (mapData.active_tracks||[]).forEach(tr=>t.push({value:'map:'+tr,label:mapTrackLabel(tr),kind:'map'}));
  (mapData.custom_books||[]).forEach(b=>t.push({value:'map:'+b.id,label:b.name,kind:'map'}));
  return t;
}
function reminderTarget(r){
  if(r.target)return r.target;
  if(r.planId)return 'plan:'+r.planId;
  return '';
}
// טקסט לימוד היום למסלול מפה אחד (רק החסרים אם onlyUndone). when = המועד שלגביו מחושבת המכסה (ברירת מחדל: עכשיו).
function buildMapStudyText(track,onlyUndone,when){
  try{
    if(!mapData[track]||!mapData[track].setup_date||!mapData[track].holding_point)return '';
    const d=getMapDaily(track,when);if(!d.model)return '';
    let cnt,firstIdx;
    if(onlyUndone){const r=mapDailyMissing(track,d,1);cnt=r.count;firstIdx=r.first[0];}
    else{cnt=d.count;firstIdx=d.hi>=d.lo?d.lo:d.debts[0];}
    if(!cnt)return '';
    const first=trackItemAt(track,firstIdx,d.model);if(!first)return '';
    const isCustom=isCustomTrack(track),cxBook=isCustom?getCxBook(track):null;
    const prefix=isCustom?'':(track==='shas'||track==='mishna'?'מסכת ':'ספר ');
    const unit=isCustom?((cxBook&&cxBook.unitLabel)||'יחידה'):(track==='shas'?'דף':'פרק');
    const more=cnt>1?` (+${cnt-1})`:'';
    return `${mapTrackLabel(track)} — ${prefix}${first.name} ${unit} ${intToGematria(first.idx)}${more}`;
  }catch(e){return '';}
}
// טקסט לימוד לכל יעד ('' = הכול). dateStr חל על תוכניות; when על מסלולי מפה (מכסה למועד הרלוונטי, לא תמיד "היום").
function buildTargetStudyText(target,onlyUndone,dateStr,when){
  if(!target){
    const planTxt=buildStudyTextForDate(dateStr,onlyUndone,'');
    const mapTxt=[...(mapData.active_tracks||[]),...(mapData.custom_books||[]).map(b=>b.id)]
      .map(tr=>buildMapStudyText(tr,onlyUndone,when)).filter(Boolean).join(', ');
    return [planTxt,mapTxt].filter(Boolean).join(', ');
  }
  if(target.indexOf('plan:')===0)return buildStudyTextForDate(dateStr,onlyUndone,target.slice(5));
  if(target.indexOf('map:')===0)return buildMapStudyText(target.slice(4),onlyUndone,when);
  return '';
}

// ════ REMINDERS ════
function getEffectiveReminders(){
  const list=(settings.reminders||[]).filter(r=>r.enabled).map(r=>({...r}));
  if(settings.autoTrackReminders){
    for(const t of getStudyTargets()){
      list.push({id:'auto_'+t.value,label:'זמן ללמוד: '+t.label,time:settings.autoTrackTime||'20:00',repeat:'daily',weekday:0,enabled:true,includeStudy:true,target:t.value,auto:true});
    }
  }
  return list;
}
// דילוג על תזכורת במועד נתון כשהיעד כבר נלמד / אין בו מה ללמוד. when = מועד ההתראה בפועל.
function reminderShouldSkip(r,ds,when){
  const target=reminderTarget(r);
  const check=r.auto||(target&&r.includeStudy);
  if(!check)return false;
  return !buildTargetStudyText(target,true,ds,when);
}

// ── תזמון מתואם: מחשבים את מצב ההתראות הרצוי (בלי RPC), משווים למצב שנשמר ומשנים רק את ההפרש ──
// מזהה התראה דטרמיניסטי לכל (תזכורת, תאריך) ⇒ שני מופעים (רקע+ממשק) שמתזמנים במקביל אינם יכולים ליצור כפילות.
const KEY_SCHED='mlr_sched_v1',KEY_SCHED_LOCK='mlr_sched_lock_v1';
const SCHED_POOL=4,SCHED_FULL_REBUILD_MS=24*3600*1000,_instanceId=uid();
function _hash32(str){let h=5381;for(let i=0;i<str.length;i++)h=((h<<5)+h+str.charCodeAt(i))|0;return h>>>0;}
function _sleep(ms){return new Promise(r=>setTimeout(r,ms));}
async function _pool(items,fn,n){let next=0;const w=async()=>{while(next<items.length){const it=items[next++];await fn(it);}};await Promise.all(Array.from({length:Math.min(n,items.length)},w));}
function reminderOccurrences(r,now){
  if(r.repeat==='startup')return[];
  const[hh,mm]=(r.time||'20:00').split(':').map(Number);
  const count=r.repeat==='daily'?14:r.repeat==='weekly'?8:1;
  let d=new Date(now);d.setHours(hh,mm,0,0);
  if(d<=now)d.setDate(d.getDate()+1);
  if(r.repeat==='weekly'){while(d.getDay()!==(r.weekday??0))d.setDate(d.getDate()+1);}
  const target=reminderTarget(r),out=[];
  for(let i=0;i<count;i++){
    const ds=localDateStr(d);
    if(!reminderShouldSkip(r,ds,d)){
      let body=r.label;
      if(r.includeStudy){const study=buildTargetStudyText(target,false,ds,d);if(study)body+=`\nהלימוד של היום: ${study}`;}
      const at=d.toISOString();
      out.push({key:r.id+'|'+ds,at,title:'תזכורת לימוד',body,h:_hash32(at+'\n'+body).toString(36)});
    }
    if(r.repeat==='daily')d.setDate(d.getDate()+1);
    else if(r.repeat==='weekly')d.setDate(d.getDate()+7);
    else break;
  }
  return out;
}
function desiredReminderSlots(now){
  const m=new Map();
  for(const r of getEffectiveReminders())for(const o of reminderOccurrences(r,now))m.set(o.key,o);
  return m;
}
async function _readSchedState(){
  try{const r=await Otzaria.call('storage.get',{key:KEY_SCHED});if(r&&r.success&&r.data&&r.data.v===1&&r.data.slots&&typeof r.data.slots==='object')return r.data;}catch(e){}
  return null;
}
// חכירה רכה בין מופעים (אחסון משותף): מקטינה עבודה כפולה; נכונות מובטחת גם בלעדיה בזכות מזהים דטרמיניסטיים
async function _acquireSchedLease(){
  for(let i=0;i<8;i++){
    let cur=null;try{const r=await Otzaria.call('storage.get',{key:KEY_SCHED_LOCK});if(r&&r.success)cur=r.data;}catch(e){}
    const now=Date.now();
    if(!cur||cur.owner===_instanceId||!(cur.until>now)){
      try{await Otzaria.call('storage.set',{key:KEY_SCHED_LOCK,value:{owner:_instanceId,until:now+15000}});}catch(e){return false;}
      await _sleep(60);
      try{const r2=await Otzaria.call('storage.get',{key:KEY_SCHED_LOCK});if(r2&&r2.success&&r2.data&&r2.data.owner===_instanceId)return true;}catch(e){}
    }
    await _sleep(400);
  }
  return false;
}
async function _releaseSchedLease(){try{await Otzaria.call('storage.set',{key:KEY_SCHED_LOCK,value:{owner:null,until:0}});}catch(e){}}
async function _callOk(method,params){try{const r=await Otzaria.call(method,params);return !(r&&r.success===false);}catch(e){return false;}}
async function reconcileReminders(){
  const stats={added:0,cancelled:0,kept:0,failed:0,fullRebuild:false};
  const have=await _acquireSchedLease();
  try{
    const now=new Date();
    let state=await _readSchedState();
    // מצב חסר (מיגרציה מגרסה קודמת / כשל קריאה) או ישן מ-24 שעות: בנייה מלאה מחדש — ריפוי עצמי למקרה שמערכת ההפעלה איבדה התראות
    if(!state||!(Date.parse(state.fullAt)>now.getTime()-SCHED_FULL_REBUILD_MS)){
      await _callOk('notifications.cancelAll');
      state={v:1,slots:{},fullAt:now.toISOString()};stats.fullRebuild=true;
    }
    const slots=state.slots;
    for(const k in slots)if(!(Date.parse(slots[k].at)>now.getTime()))delete slots[k]; // כבר נורו
    const desired=desiredReminderSlots(now);
    const toCancel=[],toAdd=[],used=new Set();
    for(const k in slots)used.add(slots[k].id);
    for(const k in slots)if(!desired.has(k))toCancel.push(k);
    for(const k of [...desired.keys()].sort()){
      const o=desired.get(k),s=slots[k];
      if(s&&s.h===o.h){stats.kept++;continue;}
      let id=s?s.id:1000000000+(_hash32(k)%1000000000);
      if(!s){while(used.has(id))id++;used.add(id);}
      toAdd.push({k,o,id,replace:!!s});
    }
    await _pool(toCancel,async k=>{
      if(await _callOk('notifications.cancel',{id:slots[k].id})){delete slots[k];stats.cancelled++;}else stats.failed++;
    },SCHED_POOL);
    const sched=a=>_callOk('notifications.scheduleSystem',{title:a.o.title,body:a.o.body,scheduledTime:a.o.at,id:a.id});
    await _pool(toAdd,async a=>{
      let ok=await sched(a);
      if(!ok&&a.replace){await _callOk('notifications.cancel',{id:a.id});ok=await sched(a);}
      if(ok){slots[a.k]={id:a.id,at:a.o.at,h:a.o.h};stats.added++;}else stats.failed++;
    },SCHED_POOL);
    state.updated=now.toISOString();
    try{await Otzaria.call('storage.set',{key:KEY_SCHED,value:state});}catch(e){}
  }finally{if(have)await _releaseSchedLease();}
  return stats;
}
// נקודת כניסה: מקבצת קריאות חופפות באותו מופע (ריצה אחת + ריצה חוזרת אחת אם התבקשה בינתיים)
let _schedBusy=null,_schedAgain=false;
function scheduleAllReminders(){
  if(_schedBusy){_schedAgain=true;return _schedBusy;}
  _schedBusy=(async()=>{try{do{_schedAgain=false;try{await reconcileReminders();}catch(e){}}while(_schedAgain);}finally{_schedBusy=null;}})();
  return _schedBusy;
}
async function fireStartupReminders(background){
  const list=getEffectiveReminders().filter(r=>r.repeat==='startup');
  if(!list.length)return;
  let fired={};
  try{const r=await Otzaria.call('storage.get',{key:KEY_STARTUP_FIRED});if(r.success&&r.data)fired=r.data;}catch(e){}
  const today=todayStr();let changed=false;
  for(const r of list){
    if(fired[r.id]===today)continue;
    if(reminderShouldSkip(r,today))continue;
    let body=r.label;
    if(r.includeStudy){const study=buildTargetStudyText(reminderTarget(r),true,today);if(study)body+=`\nהלימוד של היום: ${study}`;}
    try{
      if(background)await Otzaria.call('notifications.sendSystem',{title:'תזכורת לימוד',body});
      else await Otzaria.call('notifications.showInApp',{message:body.replace('\n',' — '),type:'info'});
      fired[r.id]=today;changed=true;
    }catch(e){}
  }
  if(changed)try{await Otzaria.call('storage.set',{key:KEY_STARTUP_FIRED,value:fired});}catch(e){}
}

// ════ מופע רקע ════
// טוען רק את מה שהתזכורות צריכות: הגדרות תמיד; תוכניות/מפה רק אם יש תזכורת עם טקסט לימוד. אין טעינת היסטוריית טיימר או כותרות.
async function loadReminderData(){
  await loadSettings();
  const need=!!settings.autoTrackReminders||(settings.reminders||[]).some(r=>r.enabled&&r.includeStudy);
  if(need){await loadPlans();await loadMapData();}
  return need;
}
async function runBackgroundWork(){
  try{
    await loadReminderData();
    await scheduleAllReminders();
    await fireStartupReminders(true);
  }catch(e){}
  finally{try{await Otzaria.call('plugin.backgroundDone');}catch(e){}}
}
