const {DatabaseSync} = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {embed,embedMeanings,meaningText,meaningVersion,prepare,match,allowsGroup,parseCSV,mask,maskPrivate,normalize,subject,loadWebExamples,inferWebSymptom,incidentFacts} = require('./engine.cjs');
const {describe,observation,observedDepartments,loadObservations,inferObservation} = require('./description.cjs');
const locations=require('./locations');
const zukko=require('./zukko.cjs');
const privateDir=process.env.UNIPULSE_DATA || path.join(__dirname,'private','workspace-v2');
fs.mkdirSync(privateDir,{recursive:true});
const db=new DatabaseSync(path.join(privateDir,'unipulse.sqlite'));
db.function('is_deanery_building',{deterministic:true},(building,text)=>Number(locations.isDeaneryBuilding(building,text)));
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
db.exec([
  'CREATE TABLE IF NOT EXISTS users(email TEXT PRIMARY KEY,role TEXT,name TEXT,faculty TEXT,dept TEXT,salt TEXT,pw TEXT,temporary INTEGER)',
  'CREATE TABLE IF NOT EXISTS tickets(id INTEGER PRIMARY KEY,theme TEXT,dept TEXT,status TEXT,faculty TEXT,specialist TEXT DEFAULT \'\',resolution TEXT DEFAULT \'\',closed TEXT DEFAULT \'\',suggested INTEGER)',
  'CREATE TABLE IF NOT EXISTS appeals(id TEXT PRIMARY KEY,ticket INTEGER REFERENCES tickets(id),text TEXT,time TEXT,building TEXT,room TEXT,route TEXT,owner TEXT,fingerprint TEXT,vector BLOB)',
  'CREATE INDEX IF NOT EXISTS appeals_ticket ON appeals(ticket)',
  'CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT)'
].join(';'));
const roster=parseCSV(fs.readFileSync(path.join(__dirname,'assets','departments.csv'),'utf8'),['department_id','department_name']);
const depts=Object.fromEntries(roster.map(d=>[d.department_id,d.department_name]));
const scopes=Object.fromEntries(roster.map(d=>[d.department_id,d.responsibilities.split(';')[0]]));
const roles={student:'Студент',teacher:'Преподаватель',lead:'Деканат',owner:'Ответственный',admin:'Администратор'};
const emailPattern=/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
const hash=(pw,salt)=>crypto.scryptSync(pw,salt,32).toString('hex');
function addUser(email,role,name,faculty='',dept='',pw=crypto.randomBytes(10).toString('base64url'),temporary=1){
  const salt=crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,?,?)').run(email,role,name,faculty,dept,salt,hash(pw,salt),temporary);
  return pw;
}
const publicUser=u=>({email:u.email,name:u.name,role:u.role,faculty:u.faculty,dept:u.dept,temporary:!!u.temporary});
function transaction(fn){db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
if(!db.prepare('SELECT email FROM users LIMIT 1').get()){
  transaction(()=>{
    const passwords=[];
    for(const [role,name] of Object.entries(roles)){
      const email=role+'@unipulse.test';
      const dept=role==='owner'?'D12':'';
      passwords.push(email+' '+addUser(email,role,name,'ИМФИТ',dept));
    }
    for(const id of Object.keys(depts).filter(id=>id!=='D12')){
      const email=id.toLowerCase()+'@unipulse.test';
      passwords.push(email+' '+addUser(email,'owner','Дежурный · '+id,'',id));
    }
    fs.writeFileSync(path.join(privateDir,'first-login.txt'),passwords.join('\n'),{mode:0o600});
  });
}
if(!db.prepare("PRAGMA table_info(tickets)").all().some(c=>c.name==='assignee')){
  db.exec("ALTER TABLE tickets ADD COLUMN assignee TEXT DEFAULT ''");
}
if(!db.prepare("PRAGMA table_info(tickets)").all().some(c=>c.name==='delegated')){
  db.exec("ALTER TABLE tickets ADD COLUMN delegated INTEGER DEFAULT 0");
}
function primaryOwner(dept){
  return db.prepare("SELECT email FROM users WHERE role='owner' AND dept=? ORDER BY rowid LIMIT 1").get(dept)?.email||'';
}
function refreshGroupOwner(id){
  const task=db.prepare("SELECT dept,assignee FROM tickets WHERE id=? AND status='open' AND delegated=0").get(id);
  if(!task)return;
  const votes=db.prepare("SELECT a.route,count(*) n FROM appeals a JOIN appeal_ai ai ON ai.appeal=a.id WHERE a.ticket=? AND a.route<>'' GROUP BY a.route ORDER BY n DESC,a.route").all(id);
  const winner=votes[0];
  if(!winner || winner.route===task.dept || winner.n*2<=votes.reduce((sum,v)=>sum+v.n,0))return;
  const owner=primaryOwner(winner.route);
  db.prepare('UPDATE tickets SET dept=?,assignee=? WHERE id=?').run(winner.route,owner,id);
  if(task.assignee)db.prepare('INSERT INTO ticket_alerts(email,message) VALUES(?,?)').run(task.assignee,'По новым обращениям задача UP-'+id+' передана в '+depts[winner.route]+'.');
}
function syncOwners(){
  const pending=db.prepare("SELECT id,dept FROM tickets t WHERE status<>'closed' AND (assignee='' OR NOT EXISTS(SELECT 1 FROM users u WHERE u.email=t.assignee AND u.role='owner' AND u.dept=t.dept))").all();
  const write=db.prepare('UPDATE tickets SET assignee=? WHERE id=?');
  for(const t of pending)write.run(primaryOwner(t.dept),t.id);
}
syncOwners();
db.exec("CREATE TABLE IF NOT EXISTS appeal_faculty(id TEXT PRIMARY KEY REFERENCES appeals(id),faculty TEXT)");
db.exec("CREATE INDEX IF NOT EXISTS appeal_faculty_name ON appeal_faculty(faculty)");
db.exec('CREATE TABLE IF NOT EXISTS appeal_meanings(appeal TEXT REFERENCES appeals(id),version TEXT,vector BLOB NOT NULL,PRIMARY KEY(appeal,version))');
db.exec("CREATE TABLE IF NOT EXISTS appeal_ai(appeal TEXT PRIMARY KEY REFERENCES appeals(id),category TEXT NOT NULL,model TEXT NOT NULL)");
db.exec('CREATE INDEX IF NOT EXISTS appeals_time_ticket ON appeals(time,ticket)');
db.exec("INSERT OR IGNORE INTO appeal_faculty SELECT a.id,t.faculty FROM appeals a JOIN tickets t ON a.ticket=t.id WHERE a.id LIKE 'WEB-%' AND t.faculty<>''");
if(!db.prepare("PRAGMA table_info(appeals)").all().some(c=>c.name==='channel')){
  db.exec("ALTER TABLE appeals ADD COLUMN channel TEXT DEFAULT 'csv'");
  db.exec("UPDATE appeals SET channel='web' WHERE id LIKE 'WEB-%'");
}
db.exec("CREATE TABLE IF NOT EXISTS merged_tickets(old INTEGER PRIMARY KEY,target INTEGER NOT NULL)");
db.exec("CREATE TABLE IF NOT EXISTS ticket_alerts(id INTEGER PRIMARY KEY,email TEXT,message TEXT)");
db.exec("CREATE TABLE IF NOT EXISTS clarifications(appeal TEXT PRIMARY KEY REFERENCES appeals(id),question TEXT,answer TEXT DEFAULT '')");
// Use the same appeal-level scope for the queue, originals, exports and activity.
function sourceScope(user){
  if(user.role==='lead'){
    if(!user.faculty)return {where:'0',params:[]};
    const own='EXISTS (SELECT 1 FROM appeal_faculty f WHERE f.id=a.id AND f.faculty=?)';
    const unassigned="a.channel='csv' AND NOT EXISTS (SELECT 1 FROM appeal_faculty f WHERE f.id=a.id AND f.faculty<>'')";
    const facultyScope=user.includeUnassignedCsv?'('+own+' OR ('+unassigned+'))':own;
    return {where:'is_deanery_building(a.building,a.text)=1 AND '+facultyScope,params:[user.faculty]};
  }
  if(['student','teacher'].includes(user.role))return {where:'a.owner=?',params:[user.email]};
  return {where:'1',params:[]};
}
function canSee(user,t){
  if(user.role==='owner' && user.allDepartments)return true;
  if(user.role==='owner') return !!user.dept && t.dept===user.dept && (t.assignee===user.email || (t.status==='closed'&&!t.assignee));
  if(!['lead','student','teacher'].includes(user.role))return false;
  const scope=sourceScope(user);
  return !!db.prepare('SELECT 1 FROM appeals a WHERE a.ticket=? AND '+scope.where+' LIMIT 1').get(t.id,...scope.params);
}
function tickets(user){
  const rows=db.prepare('SELECT t.*,count(a.id) AS count,min(a.time) AS first,max(a.time) AS last FROM tickets t JOIN appeals a ON a.ticket=t.id GROUP BY t.id ORDER BY last DESC,t.id DESC').all().filter(t=>canSee(user,t));
  for(const t of rows){
    const evidence=sources(user,t);
    if(user.allDepartments)t.sourceIds=evidence.map(a=>a.id);
    t.aliases=db.prepare('SELECT old FROM merged_tickets WHERE target=?').all(t.id).map(a=>a.old);
    const details=db.prepare("SELECT c.appeal,c.question,c.answer FROM clarifications c JOIN appeals a ON a.id=c.appeal WHERE a.ticket=?").all(t.id);
    t.questions=details.filter(q=>evidence.some(a=>a.id===q.appeal));
    t.needsPlace=evidence.some(a=>locations.options(a.building).length>0) ||
      (!evidence.some(a=>a.room||a.building)&&evidence.some(a=>['network','projector'].includes(subject(normalize(a.text))))&&!t.questions.some(q=>q.answer));
    const categories=new Map();
    const classified=evidence.filter(a=>a.aiCategory);
    const routed=classified.filter(a=>a.analysedRoute===t.dept);
    for(const a of routed.length?routed:classified)categories.set(a.aiCategory,(categories.get(a.aiCategory)||0)+1);
    t.category=[...categories].sort((a,b)=>b[1]-a[1])[0]?.[0] || t.theme;
    t.suggested=null;
    const {title,nextStep}=describe(evidence,t.category);
    t.theme=title;
    t.nextStep=nextStep;
    const places=new Map();
    for(const a of evidence){
      if(!a.room&&!a.building)continue;
      const key=JSON.stringify([a.building,a.room]);
      if(!places.has(key))places.set(key,{building:a.building,room:a.room,count:0});
      places.get(key).count++;
    }
    t.places=[...places.values()];
    t.room=t.places[0]?.room||'';
    t.building=t.places[0]?.building||'';
    t.ownerName=t.assignee?db.prepare('SELECT name FROM users WHERE email=?').get(t.assignee)?.name||'':'';
    delete t.specialist;delete t.assignee;
    if(['student','teacher','lead'].includes(user.role)){
      t.count=evidence.length;t.first=evidence[0].time;t.last=evidence.at(-1).time;
    }
  }
  return rows;
}
function sources(user,t){
  const scope=sourceScope(user);
  return db.prepare('SELECT a.id,time,building,room,text,channel,a.route AS analysedRoute,ai.category AS aiCategory FROM appeals a LEFT JOIN appeal_ai ai ON ai.appeal=a.id WHERE a.ticket=? AND '+scope.where+' ORDER BY time').all(t.id,...scope.params);
}
let queue=Promise.resolve();
async function restorePublicAddresses(){
  const migration='verified-street-names-v1';
  if(db.prepare('SELECT 1 FROM meta WHERE k=?').get(migration))return;
  const affected=db.prepare("SELECT id,text,building,fingerprint FROM appeals WHERE channel='csv' AND (instr(text,'[имя скрыто]')>0 OR instr(building,'[имя скрыто]')>0)").all();
  const originals=new Map(affected.map(row=>[row.id,row]));
  const corrections=[];
  if(affected.length){
    const raw=fs.readFileSync(path.join(__dirname,'assets','appeals.csv'),'utf8');
    for(const row of parseCSV(raw,['appeal_id','created_at','text'])){
      const old=originals.get(row.appeal_id);
      if(!old)continue;
      const fixed=prepare(row);
      if(old.fingerprint!==fixed.fingerprint)continue;
      const text=maskPrivate(row.text.trim().normalize('NFC'))===old.text ? fixed.text : old.text;
      const building=row.building && maskPrivate(row.building.normalize('NFC'))===old.building ? fixed.building : old.building;
      if(text!==old.text || building!==old.building)corrections.push({old,text,building});
    }
  }
  const changed=corrections.filter(r=>r.text!==r.old.text);
  const vectors=changed.length?await embed(changed.map(r=>({appeal_id:r.old.id,text:normalize(r.text)}))):new Map();
  transaction(()=>{
    for(const {old,text,building} of corrections){
      const vector=vectors.get(old.id);
      const updated=db.prepare('UPDATE appeals SET text=?,building=?,vector=coalesce(?,vector) WHERE id=? AND text=? AND building=?').run(text,building,vector?Buffer.from(vector.buffer,vector.byteOffset,vector.byteLength):null,old.id,old.text,old.building);
      if(updated.changes && vector)db.prepare('DELETE FROM appeal_meanings WHERE appeal=?').run(old.id);
    }
    db.prepare('INSERT OR IGNORE INTO meta VALUES(?,?)').run(migration,'1');
    const pending=db.prepare("SELECT a.id,a.building FROM appeals a JOIN tickets t ON a.ticket=t.id JOIN users u ON a.owner=u.email LEFT JOIN clarifications c ON c.appeal=a.id WHERE c.appeal IS NULL AND t.status<>'closed' AND a.channel IN ('web','microphone') AND u.role IN ('student','teacher')").all();
    const question=db.prepare('INSERT OR IGNORE INTO clarifications(appeal,question) VALUES(?,?)');
    for(const row of pending){
      if(locations.options(row.building).length)question.run(row.id,'На какой улице находится указанный корпус №'+locations.numberOf(row.building)+'?');
    }
  });
}
function ingest(raw,user,reviewed=null){
  return enqueue(()=>processRows(raw,user,null,reviewed));
}
function enqueue(job){
  const task=queue.then(job);
  queue=task.catch(()=>{});
  return task;
}
const detailQuestion='Что именно произошло и при каком действии вы заметили проблему?';
async function processRows(raw,user,edit=null,reviewed=null){
  const rows=raw.map(row=>{
    const item=prepare(row);
    item.owner=user.email;
    item.channel=user.importing?'csv':row.channel||'web';
    item.faculty=user.importing?String(row.faculty||'').trim().slice(0,120):(user.faculty||'');
    if(user.importing && ['teacher','lead'].includes(user.role) && item.faculty && item.faculty!==user.faculty)throw Error('В файле указан другой факультет.');
    return item;
  });
  const known=db.prepare('SELECT fingerprint FROM appeals WHERE id=?');
  const fresh=edit?rows:rows.filter(r=>{
    const old=known.get(r.id);
    if(old && old.fingerprint!==r.fingerprint) throw Error('ID '+r.id+' уже принадлежит другой записи.');
    return !old;
  });
  if(!fresh.length)return {ticket:rows.length===1?db.prepare('SELECT ticket FROM appeals WHERE id=?').get(rows[0].id).ticket:undefined,added:0,duplicates:rows.length,created:0,linked:0,cloud:0,local:0,unrouted:[]};
  // Only open reports near this batch can be candidates. Backfill their second
  // embedding on demand so existing databases remain usable without a reimport.
  const times=fresh.map(r=>Date.parse(r.time));
  const earliest=new Date(times.reduce((a,b)=>Math.min(a,b))-12*3600000).toISOString();
  const latest=new Date(times.reduce((a,b)=>Math.max(a,b))+12*3600000).toISOString();
  const missing=db.prepare("SELECT a.id,a.text FROM appeals a JOIN tickets t ON a.ticket=t.id LEFT JOIN appeal_meanings m ON m.appeal=a.id AND m.version=? WHERE t.status<>'closed' AND a.time BETWEEN ? AND ? AND m.appeal IS NULL").all(meaningVersion,earliest,latest);
  const [vectors,examples,meanings,intents]=await Promise.all([
    embed(fresh.map(r=>({appeal_id:r.id,text:r.normalized}))),loadWebExamples(),
    embedMeanings([...missing,...fresh].map(r=>({appeal_id:r.id,text:meaningText(r.text)}))),
    loadObservations()
  ]);
  function readActive(){
    const active=new Map();
    const candidates=db.prepare("SELECT a.*,c.question,c.answer,f.faculty,m.vector AS meaningBytes,t.faculty AS ticketFaculty,t.suggested,t.status FROM appeals a JOIN tickets t ON a.ticket=t.id LEFT JOIN clarifications c ON c.appeal=a.id LEFT JOIN appeal_faculty f ON f.id=a.id LEFT JOIN appeal_meanings m ON m.appeal=a.id AND m.version=? WHERE t.status<>'closed' AND t.id IN (SELECT ticket FROM appeals WHERE time BETWEEN ? AND ?) ORDER BY a.time,a.id");
    for(const row of candidates.all(meaningVersion,earliest,latest)){
      if(edit && row.id===edit.appeal)continue;
      if(row.question===detailQuestion && row.answer)row.text+=' '+row.answer;
      if(!active.has(row.ticket))active.set(row.ticket,{id:row.ticket,faculty:row.ticketFaculty,suggested:row.suggested,status:row.status,members:[]});
      const bytes=Uint8Array.from(row.vector);
      const normalized=normalize(row.text);
      const member={...row,normalized,subject:subject(normalized),observation:observation(normalized),facts:incidentFacts(normalized,row.time),vector:new Float32Array(bytes.buffer),
        meaning:meanings.get(row.id) || (row.meaningBytes && new Float32Array(Uint8Array.from(row.meaningBytes).buffer))};
      inferWebSymptom(member,examples);
      member.inferred=inferObservation(member,intents);
      active.get(row.ticket).members.push(member);
    }
    return active;
  }
  fresh.sort((a,b)=>a.time.localeCompare(b.time));
  for(const r of fresh){
    r.vector=vectors.get(r.id);
    r.meaning=meanings.get(r.id);
    r.observation=observation(r.normalized);
    if(!r.route && observedDepartments[r.observation])r.route=observedDepartments[r.observation];
    r.inferred=inferObservation(r,intents);
    r.facts=incidentFacts(r.normalized,r.time);
    inferWebSymptom(r,examples);
  }
  const catalog=Object.fromEntries(roster.map(d=>[d.department_id,d.department_name+' · '+d.responsibilities]));
  const previous=!reviewed && zukko.status().mode==='zukko'?[...readActive().values()].flatMap(group=>group.members.map(member=>({...member,group}))):[];
  const decisions=reviewed ? new Map(fresh.map(row=>[row.id,reviewed.get(row.id)])) : await zukko.analyze(fresh,previous,catalog);
  return transaction(()=>{
    if(edit && !db.prepare("SELECT 1 FROM appeals a JOIN tickets t ON t.id=a.ticket JOIN clarifications c ON c.appeal=a.id WHERE a.id=? AND t.id=? AND t.status='open' AND t.dept='' AND c.answer='' AND (SELECT count(*) FROM appeals WHERE ticket=t.id)=1").get(edit.appeal,edit.ticket))throw Error('Заявка обновилась. Откройте её снова.');
    const saveMeaning=db.prepare('INSERT OR IGNORE INTO appeal_meanings VALUES(?,?,?)');
    function persistMeaning(id){
      const v=meanings.get(id);
      saveMeaning.run(id,meaningVersion,Buffer.from(v.buffer,v.byteOffset,v.byteLength));
    }
    for(const row of missing)persistMeaning(row.id);
    // A task can be closed or its location clarified while the remote model is responding.
    const active=readActive();
    const byAppeal=new Map([...active.values()].flatMap(g=>g.members.map(m=>[m.id,g])));
    const add=db.prepare('INSERT INTO appeals(id,ticket,text,time,building,room,route,owner,fingerprint,vector,channel) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
    const insert=db.prepare("INSERT INTO tickets(theme,dept,status,faculty,suggested,assignee) VALUES(?,?,'open',?,?,?)");
    let created=0,linked=0;
    for(const r of fresh){
      const decision=decisions.get(r.id);
      let target;
      if(decision){
        r.route=decision.department || '';
        const group=byAppeal.get(decision.related);
        if(group && allowsGroup(r,group.members,group.faculty))target=group;
      }else{
        const {chosen,score}=match(r,active.values());
        if(score>=2)target=chosen;
      }
      let id;
      if(target){
        id=target.id;linked++;
        if(r.route)db.prepare("UPDATE tickets SET theme=?,dept=?,assignee=? WHERE id=? AND dept=''").run(r.theme,r.route,primaryOwner(r.route),id);
      }else if(edit){
        id=edit.ticket;
        db.prepare('UPDATE tickets SET theme=?,dept=?,assignee=? WHERE id=?').run(r.theme,r.route,primaryOwner(r.route),id);
        active.set(id,{id,faculty:r.faculty,members:[],status:'open'});
      }else{
        id=Number(insert.run(r.theme,r.route,r.faculty,null,primaryOwner(r.route)).lastInsertRowid);
        active.set(id,{id,faculty:r.faculty,members:[],status:'open'});
        created++;
      }
      byAppeal.set(r.id,active.get(id));
      r.ticket=id;
      active.get(id).members.push(r);
      const encoded=Buffer.from(r.vector.buffer,r.vector.byteOffset,r.vector.byteLength);
      if(edit){
        db.prepare('UPDATE appeals SET ticket=?,route=?,vector=?,building=?,room=? WHERE id=?').run(id,r.route,encoded,r.building,r.room,r.id);
        db.prepare('UPDATE clarifications SET answer=? WHERE appeal=?').run(edit.answer,r.id);
        db.prepare('DELETE FROM appeal_meanings WHERE appeal=?').run(r.id);
        db.prepare('DELETE FROM appeal_ai WHERE appeal=?').run(r.id);
        if(id!==edit.ticket){
          db.prepare('UPDATE merged_tickets SET target=? WHERE target=?').run(id,edit.ticket);
          db.prepare('INSERT INTO merged_tickets VALUES(?,?)').run(edit.ticket,id);
        }
      }else add.run(r.id,id,r.text,r.time,r.building,r.room,r.route,user.email,r.fingerprint,encoded,r.channel);
      persistMeaning(r.id);
      if(decision)db.prepare('INSERT INTO appeal_ai VALUES(?,?,?)').run(r.id,decision.category,decision.model);
      if(!edit && r.faculty)db.prepare('INSERT INTO appeal_faculty VALUES(?,?)').run(r.id,r.faculty);
      if(!edit && ['student','teacher'].includes(user.role) && ['web','microphone'].includes(r.channel)){
        const question=!r.route && !target?detailQuestion:locations.options(r.building).length?'На какой улице находится указанный корпус №'+locations.numberOf(r.building)+'?':
          !r.building && !r.room && ['network','projector'].includes(r.subject)?'В какой аудитории или корпусе это произошло?':'';
        if(question)db.prepare('INSERT INTO clarifications(appeal,question) VALUES(?,?)').run(r.id,question);
      }
    }
    for(const id of new Set(fresh.filter(r=>decisions.has(r.id)).map(r=>r.ticket)))refreshGroupOwner(id);
    const pendingDept=db.prepare("SELECT 1 FROM tickets WHERE id=? AND dept=''");
    const unrouted=user.importing?fresh.filter(r=>pendingDept.get(r.ticket)).map(r=>r.id):[];
    return {unrouted,ticket:rows.length===1?fresh[0].ticket:undefined,added:fresh.length,duplicates:rows.length-fresh.length,created,linked,cloud:decisions.size,local:fresh.length-decisions.size};
  });
}
function update(user,id,action,value){
  const t=db.prepare('SELECT * FROM tickets WHERE id=? AND EXISTS(SELECT 1 FROM appeals WHERE ticket=tickets.id)').get(id);
  if(action==='answer'){
    if(!t||!canSee(user,t)||t.status==='closed'||!['student','teacher'].includes(user.role)||!value.trim())throw Error('Невозможно отправить уточнение.');
    const detail=db.prepare("SELECT a.*,f.faculty FROM appeals a JOIN clarifications c ON c.appeal=a.id LEFT JOIN appeal_faculty f ON f.id=a.id WHERE a.ticket=? AND a.owner=? AND c.question=? AND c.answer=''").get(id,user.email,detailQuestion);
    if(detail && !t.dept && t.status==='open' && db.prepare('SELECT count(*) n FROM appeals WHERE ticket=?').get(id).n===1){
      const answer=mask(value.trim().slice(0,800));
      const row={appeal_id:detail.id,created_at:detail.time,building:detail.building,room:detail.room,channel:detail.channel,text:detail.text.slice(0,5100)+' '+answer};
      return enqueue(()=>processRows([row],{...user,faculty:detail.faculty||''},{ticket:id,appeal:detail.id,answer}));
    }
    return transaction(()=>{
      const pending=db.prepare("SELECT c.appeal,c.question,a.building,a.room FROM clarifications c JOIN appeals a ON a.id=c.appeal WHERE a.ticket=? AND a.owner=? AND c.answer=''").all(id,user.email);
      if(!pending.length)throw Error('Запрос уже обработан.');
      const answer=mask(value.trim().slice(0,800));
      for(const row of pending){
        if(row.question.startsWith('На какой улице находится указанный корпус')){
          const chosen=locations.options(row.building).find(option=>locations.streetOf(option)===locations.streetOf(answer) || (/кампус/iu.test(answer) && option.startsWith('Кампус')));
          if(!chosen)throw Error('Укажите улицу из вариантов: '+locations.options(row.building).join(' / '));
          db.prepare('UPDATE appeals SET building=? WHERE id=?').run(chosen,row.appeal);
        }
        if(row.question.startsWith('В какой аудитории')){
          const place=prepare({text:answer,created_at:new Date().toISOString()});
          db.prepare("UPDATE appeals SET room=coalesce(nullif(?,''),room),building=coalesce(nullif(?,''),building) WHERE id=?").run(place.room,place.building,row.appeal);
        }
        db.prepare('UPDATE clarifications SET answer=? WHERE appeal=?').run(answer,row.appeal);
      }
    });
  }
  if(!t||!canSee(user,t)||user.role!=='owner')throw Error('Нет доступа к изменению задачи.');
  if(t.status==='closed')throw Error('Задача уже решена.');
  if(action==='delegate'){
    db.prepare("UPDATE tickets SET status='work',delegated=1 WHERE id=?").run(id);
  }else if(action==='start'){
    if(user.role!=='owner')throw Error('Работу принимает ответственный.');
    db.prepare("UPDATE tickets SET status='work' WHERE id=?").run(id);
  }else if(action==='close'){
    if(user.role!=='owner'||!value.trim()) throw Error('Ответственный должен указать результат решения.');
    transaction(()=>{
      db.prepare("UPDATE tickets SET status='closed',closed=?,resolution=?,suggested=NULL WHERE id=?").run(new Date().toISOString(),mask(value.slice(0,800)),id);
      db.prepare('UPDATE tickets SET suggested=NULL WHERE suggested=?').run(id);
    });
  }else throw Error('Неизвестное действие.');
}
module.exports={db,depts,scopes,roles,addUser,hash,publicUser,transaction,emailPattern,tickets,sources,ingest,update,canSee,sourceScope,syncOwners,restorePublicAddresses};
