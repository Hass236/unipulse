const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {db,depts,scopes,roles,addUser,hash,publicUser,transaction,emailPattern,tickets,sources,ingest,update,canSee,sourceScope,syncOwners}=require('./store.cjs');
const {parseCSV}=require('./analysis');
const port=Number(process.env.PORT||4183);
const showcase=process.argv.includes('--showcase');
let caseSources;
function caseOverview(){
  if(!caseSources){
    const raw=fs.readFileSync(path.join(__dirname,'assets','appeals.csv'),'utf8');
    const snapshot=require('./assets/reviewed-case.json');
    if(crypto.createHash('sha256').update(raw).digest('hex')!==snapshot.sourceHash)throw Error('Файл демонстрационного кейса изменился.');
    caseSources=new Map(parseCSV(raw,['appeal_id','text','created_at']).map(require('./engine.cjs').prepare).map(r=>[r.id,r]));
  }
  const groups=new Map();
  for(const row of db.prepare("SELECT a.id,a.fingerprint,a.ticket,t.status,t.dept,ai.category FROM appeals a JOIN tickets t ON a.ticket=t.id LEFT JOIN appeal_ai ai ON ai.appeal=a.id WHERE a.id GLOB 'UP-[0-9][0-9][0-9][0-9]' ORDER BY a.time,a.id").all()){
    const source=caseSources.get(row.id);
    if(!source || source.fingerprint!==row.fingerprint)continue;
    if(!groups.has(row.ticket))groups.set(row.ticket,{id:row.ticket,status:row.status,dept:depts[row.dept]||'Подразделение не назначено',sources:[]});
    groups.get(row.ticket).sources.push({id:row.id,text:source.text,time:source.time,building:source.building,room:source.room,category:row.category});
  }
  for(const g of groups.values())g.title=require('./description.cjs').describe(g.sources,g.sources[0].category||'').title;
  return [...groups.values()];
}
db.exec("CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,email TEXT,until INTEGER,preview INTEGER)");
const sessionToken=key=>crypto.createHash('sha256').update(key).digest('hex');
db.prepare('DELETE FROM sessions WHERE until<?').run(Date.now());
const failures=new Map();
const {readWave,voiceAppeal}=require('./voice.cjs');
let line;
const e164=/^\+[1-9]\d{6,14}$/;
function hotlineNumber(){
  const stored=db.prepare("SELECT v FROM meta WHERE k='hotline_number'").get();
  return stored?.v??(e164.test(process.env.UNIPULSE_PUBLIC_NUMBER||'')?process.env.UNIPULSE_PUBLIC_NUMBER:'');
}
function publicLine(){
  return line?.ready?{extension:line.extension,uri:line.uri,number:hotlineNumber()}:null;
}
const staticFiles={'/':'index.html','/index.html':'index.html','/app.js':'app.js','/style.css':'style.css','/locations.js':'locations.js','/mic-capture.js':'mic-capture.js','/voice-ui.js':'voice-ui.js','/greeting.wav':'assets/voice/greeting.wav'};
function json(res,data,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));}
// Existing demo sessions (1) open the shared queue. Only an explicit department selection narrows it.
const demoSession=1, departmentSession=2;
function session(res,user,preview=0){
  const key=crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(sessionToken(key),user.email,Date.now()+12*3600000,Number(preview));
  json(res,{key,user:{...publicUser(user),temporary:!preview&&!!user.temporary}});
}
async function body(req){
  let bytes=0; const chunks=[];
  for await (const chunk of req){bytes+=chunk.length;if(bytes>4e6)throw Error('Максимальный размер файла — 4 МБ.');chunks.push(chunk);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');
}
function csvCell(value){
  let str=String(value??'');
  if(/^[\s]*[=@+\-]/.test(str))str="'"+str;
  return '"'+str.replace(/"/g,'""')+'"';
}
async function handler(req,res){
  if(!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host)) return json(res,{error:'Локальный стенд'},403);
  const url=new URL(req.url,'http://127.0.0.1:'+port), p=url.pathname;
  if(req.method==='GET' && staticFiles[p]){
    const file=staticFiles[p];
    res.setHeader('Content-Type',file.endsWith('.wav')?'audio/wav':file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8');
    res.setHeader('Cache-Control','no-store'); res.end(fs.readFileSync(path.join(__dirname,file)));return;
  }
  if(req.headers.origin && req.headers.origin!=='http://'+req.headers.host) return json(res,{error:'Недопустимый источник'},403);
  if(p==='/api/config')return json(res,{showcase,roles,line:publicLine()});
  if(showcase && req.method==='GET' && p==='/api/case')return json(res,caseOverview());
  const data=req.method==='POST' && p!=='/api/voice'?await body(req):{};
  const post=req.method==='POST';
  if(post&&p==='/api/enter'&&showcase&&Object.hasOwn(roles,data.role)){
    const dept=data.role==='owner'?String(data.dept||''):'';
    const email=dept && dept!=='D12'?dept.toLowerCase()+'@unipulse.test':data.role+'@unipulse.test';
    const u=db.prepare('SELECT * FROM users WHERE role=? AND email=?').get(data.role,email);
    if(!u || (dept&&u.dept!==dept))return json(res,{error:'Демонстрационный кабинет недоступен'},403);
    return session(res,u,dept?departmentSession:demoSession);
  }
  if(post&&p==='/api/login'){
    const email=String(data.email||'').trim().toLowerCase();
    const attempts=(failures.get(email)||[]).filter(t=>t>Date.now()-60000);
    if(attempts.length>=8)throw Error('Повторите вход через минуту.');
    const u=db.prepare('SELECT * FROM users WHERE email=?').get(email);
    if(!u||!Object.hasOwn(roles,u.role)||!crypto.timingSafeEqual(Buffer.from(hash(String(data.password||''),u.salt),'hex'),Buffer.from(u.pw,'hex'))){failures.set(email,[...attempts,Date.now()]);throw Error('Проверьте почту и пароль.');}
    failures.delete(email);return session(res,u);
  }
  const key=(req.headers.authorization||'').replace(/^Bearer /,'');
  const token=sessionToken(key),current=db.prepare('SELECT * FROM sessions WHERE token=?').get(token);
  if(post&&(p==='/api/voice'||p==='/api/voice-location')){
    const actor=current&&current.until>Date.now()?db.prepare('SELECT * FROM users WHERE email=?').get(current.email):null;
    if(actor && (!Object.hasOwn(roles,actor.role)||actor.role==='admin'||(actor.temporary&&!current.preview)))return json(res,{error:'Голосовой ввод недоступен для этого аккаунта.'},403);
    if(!actor&&!showcase)return json(res,{error:'Войдите в кабинет.'},401);
    const id=String(req.headers['x-request-id']||'');
    if(!/^[a-f0-9-]{36}$/i.test(id))throw Error('Начните новый звонок.');
    if(p==='/api/voice-location')return json(res,require('./voice.cjs').clarifyVoiceLocation(id,actor||{email:'voice-demo'},data.building));
    const chunks=[];let size=0;
    for await(const chunk of req){size+=chunk.length;if(size>2100000)throw Error('Максимум 60 секунд.');chunks.push(chunk);}
    return json(res,await voiceAppeal({id,channel:'microphone',user:actor||{email:'voice-demo',faculty:''},...readWave(Buffer.concat(chunks))}));
  }
  if(!current||current.until<Date.now())return json(res,{error:'Требуется вход'},401);
  const u=db.prepare('SELECT * FROM users WHERE email=?').get(current.email);
  if(!u||!Object.hasOwn(roles,u.role)||(current.preview&&!showcase))return json(res,{error:'Требуется вход'},401);
  u.includeUnassignedCsv=showcase && current.preview===demoSession && u.role==='lead';
  u.allDepartments=showcase && current.preview===demoSession && u.role==='owner';
  if(post&&p==='/api/logout'){db.prepare('DELETE FROM sessions WHERE token=?').run(token);return json(res,{});}
  if(post&&p==='/api/password'){
    const pw=String(data.password||'');if(pw.length<10)throw Error('Нужно не менее 10 символов.');
    const salt=crypto.randomBytes(16).toString('hex');
    db.prepare('UPDATE users SET salt=?,pw=?,temporary=0 WHERE email=?').run(salt,hash(pw,salt),u.email);
    db.prepare('DELETE FROM sessions WHERE email=? AND token<>?').run(u.email,token);
    return json(res,{});
  }
  if(u.temporary&&!current.preview) return json(res,{error:'Установите постоянный пароль.'},403);
  if(post&&p==='/api/hotline'){
    if(u.role!=='admin')return json(res,{error:'Доступно администратору.'},403);
    if(typeof data.number!=='string')throw Error('Введите номер телефона.');
    const input=data.number.trim();
    const number=input.replace(/[\s()-]/g,'');
    if(input&&!e164.test(number))throw Error('Введите номер с плюсом и кодом страны.');
    db.prepare("INSERT INTO meta(k,v) VALUES('hotline_number',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(number);
    return json(res,{number,line:publicLine()});
  }
  if(p==='/api/state'&&!post){
    if(u.role==='admin'){
      const users=db.prepare("SELECT email,name,role,dept,faculty FROM users WHERE role NOT IN ('dispatch','specialist') ORDER BY name,email").all();
      return json(res,{user:publicUser(u),depts,roles,users,ai:require('./zukko.cjs').status(),hotline:hotlineNumber(),line:publicLine()});
    }
    const visible=tickets(u);
    const ids=new Set(visible.map(t=>t.id));
    const counts=new Map();
    const scope=sourceScope(u);
    for(const a of db.prepare("SELECT a.ticket,date(a.time,'+3 hours') d FROM appeals a WHERE "+scope.where).all(...scope.params)){
      if(ids.has(a.ticket)) counts.set(a.d,(counts.get(a.d)||0)+1);
    }
    const days=[...counts.keys()].sort(), activity=[];
    if(days.length){
      const end=Date.parse(days.at(-1)),start=Math.max(Date.parse(days[0]),end-29*86400000);
      for(let ms=start;ms<=end;ms+=86400000){
        const d=new Date(ms).toISOString().slice(0,10);
        activity.push({d,n:counts.get(d)||0});
      }
    }
    return json(res,{user:publicUser(u),preview:!!current.preview,allDepartments:u.allDepartments,depts,scopes,roles,tickets:visible,activity,alerts:u.role==='owner'&&!u.allDepartments?db.prepare('SELECT message FROM ticket_alerts WHERE email=? ORDER BY id DESC LIMIT 3').all(u.email):[]});
  }
  if(p==='/api/source'&&!post){
    const requestId=Number(url.searchParams.get('id'));
    const target=db.prepare('SELECT target FROM merged_tickets WHERE old=?').get(requestId)?.target||requestId;
    const t=db.prepare('SELECT * FROM tickets WHERE id=?').get(target);
    if(!t||!canSee(u,t))return json(res,{error:'Нет доступа'},403);
    return json(res,sources(u,t));
  }
  if(post&&p==='/api/appeal'&&u.role!=='admin'){
    const clientId=String(data.requestId||crypto.randomUUID());
    if(!/^[a-f0-9-]{36}$/i.test(clientId))throw Error('Обновите форму обращения.');
    if(typeof data.text!=='string'||typeof (data.building||'')!=='string'||typeof (data.room||'')!=='string'||(data.building||'').length>160||(data.room||'').length>32)throw Error('Проверьте поля обращения.');
    const id='WEB-'+crypto.createHash('sha256').update(u.email+'|'+clientId).digest('hex').slice(0,24);
    return json(res,await ingest([{appeal_id:id,text:data.text,building:data.building,room:data.room,created_at:new Date().toISOString(),manual:true}],u));
  }
  if(post&&p==='/api/import'&&!['student','admin'].includes(u.role)){
    const rows=parseCSV(String(data.csv||''),['appeal_id','created_at','text']);
    if(!rows.length||rows.length>3000)throw Error('Выберите CSV, содержащий от 1 до 3000 строк.');
    if(rows.some(r=>r.appeal_id.length>100))throw Error('Слишком длинный ID.');
    return json(res,await ingest(rows,{...u,importing:true}));
  }
  if(post&&p==='/api/update'){await update(u,Number(data.id),data.action,String(data.value||''));return json(res,{});}
  if(post&&p==='/api/account'&&u.role==='admin'){
    const email=String(data.email||'').trim().toLowerCase(), name=String(data.name||'').trim();
    const role=String(data.role||''),faculty=String(data.faculty||'').trim(),dept=String(data.dept||'');
    if(!emailPattern.test(email)||email.length>200||!name||name.length>120||faculty.length>120||!Object.hasOwn(roles,role))throw Error('Проверьте почту, имя и роль.');
    if(dept&&!Object.hasOwn(depts,dept)||role==='owner'&&!dept||role==='lead'&&!faculty)throw Error('Ответственному нужно подразделение, деканату — факультет.');
    const existing=db.prepare('SELECT * FROM users WHERE email=?').get(email);
    if(data.edit===true){
      if(!existing||!Object.hasOwn(roles,existing.role))throw Error('Пользователь не найден.');
      if(existing.email===u.email && (role!=='admin'||existing.faculty!==faculty||existing.dept!==dept))throw Error('Свою роль администратора изменить нельзя.');
      transaction(()=>{
        db.prepare('UPDATE users SET name=?,role=?,faculty=?,dept=? WHERE email=?').run(name,role,faculty,dept,email);
        if(existing.role!==role || existing.faculty!==faculty || existing.dept!==dept)db.prepare('DELETE FROM sessions WHERE email=?').run(email);
        syncOwners();
      });
      return json(res,{});
    }
    if(existing)throw Error('Такая почта уже есть в списке.');
    if(role==='student')throw Error('Добавьте студента через импорт списка.');
    return json(res,transaction(()=>{const password=addUser(email,role,name,faculty,dept);syncOwners();return {password};}));
  }
  if(!post&&p==='/api/users-export'&&u.role==='admin'){
    const list=db.prepare("SELECT email,name,role,faculty,dept FROM users WHERE role NOT IN ('dispatch','specialist') ORDER BY email").all();
    const content=[['email','name','role','faculty','department'],...list.map(row=>[row.email,row.name,roles[row.role],row.faculty,depts[row.dept]||''])];
    res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Cache-Control':'no-store'});
    return res.end('\uFEFF'+content.map(row=>row.map(csvCell).join(',')).join('\r\n'));
  }
  if(post&&p==='/api/students'&&u.role==='admin'){
    const rows=parseCSV(String(data.csv||''),['email','faculty']);
    if(!rows.length||rows.length>1000)throw Error('Нужен список от 1 до 1000 студентов.');
    const passwords=transaction(()=>rows.map(r=>{
      const email=r.email.toLowerCase();if(!emailPattern.test(email))throw Error('Неверная почта в списке.');
      if(db.prepare('SELECT 1 FROM users WHERE email=?').get(email))throw Error('Аккаунт уже существует: '+email);
      return [email,addUser(email,'student','Студент',r.faculty)];
    }));
    return json(res,{csv:'email,temporary_password\r\n'+passwords.map(r=>r.map(csvCell).join(',')).join('\r\n')});
  }
  if(p==='/api/export'&&!post&&!['student','admin'].includes(u.role)){
    const start=url.searchParams.get('from')||'',end=url.searchParams.get('to')||'',state=url.searchParams.get('status')||'all';
    if(start&&end&&start>end)throw Error('Проверьте порядок дат.');
    const data=[['Заявка','Описание проблемы','Место','Обращений','Статус','Подразделение','Первое сообщение','Последнее сообщение','Решена','Результат решения','ID обращений']];
    for(const t of tickets(u)){
      const date=new Date(Date.parse(t.closed||t.last)+3*3600000).toISOString().slice(0,10);
      if((start&&date<start)||(end&&date>end)||(state!=='all'&&state!==t.status))continue;
      data.push(['UP-'+t.id,t.theme,t.places.map(p=>[p.building,p.room?'ауд. '+p.room:''].filter(Boolean).join(', ')).join(' / '),t.count,{open:'Открыта',work:'В работе',closed:'Решена'}[t.status],depts[t.dept]||'Требует назначения',t.first,t.last,t.closed,t.resolution,sources(u,t).map(a=>a.id).join(' ')]);
    }
    res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Cache-Control':'no-store'});res.end('\uFEFF'+data.map(r=>r.map(csvCell).join(';')).join('\r\n'));return;
  }
  return json(res,{error:'Действие недоступно'},403);
}
async function main(){
  await require('./store.cjs').restorePublicAddresses();
  if(process.argv.includes('--seed')&&!db.prepare("SELECT 1 FROM meta WHERE k='seed'").get()){
    const raw=fs.readFileSync(path.join(__dirname,'assets','appeals.csv'),'utf8');
    const snapshot=require('./assets/reviewed-case.json');
    const reviewed=crypto.createHash('sha256').update(raw).digest('hex')===snapshot.sourceHash
      ? new Map(snapshot.rows.map(([id,related,department,category])=>[id,{related,department,category,model:snapshot.model}])) : null;
    const result=await ingest(parseCSV(raw,['appeal_id','created_at','text']),{email:'import',faculty:'',importing:true},reviewed);
    db.prepare("INSERT INTO meta VALUES('seed','1')").run();
    console.log('Initial import',result);
  }
  line=require('./phone.cjs').startLine(port,hotlineNumber);
  http.createServer((req,res)=>{handler(req,res).catch(e=>{if(!res.headersSent)json(res,{error:e.message},400);else res.end();});}).listen(port,'127.0.0.1',()=>console.log('UniPulse http://127.0.0.1:'+port));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
