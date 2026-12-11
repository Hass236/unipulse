'use strict';
const app=document.querySelector('#app'), modal=document.querySelector('#dialog');
const symbols={pulse:'M2 13h4l3-9 5 16 3-10 2 3h3',campus:'m2 9 10-6 10 6H2Zm3 3v6m4-6v6m6-6v6m4-6v6M3 21h18',grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',inbox:'M4 5h16l2 12v3H2v-3L4 5Zm-1 9h6l1 3h4l1-3h6',upload:'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',download:'M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5',archive:'M3 4h18v5H3z M5 10v10h14V10m-9 3h4',filter:'M3 6h18M6 12h12m-9 6h6',search:'M15 15l6 6M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',users:'M15 20v-2a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v2m13-8a4 4 0 0 1 5 4m-8-9a4 4 0 1 1-8 0 4 4 0 0 1 8 0',switch:'m8 8 4-4 4 4m-8 8 4 4 4-4',chev:'m9 6 6 6-6 6',back:'m15 6-6 6 6 6',close:'m6 6 12 12M6 18 18 6',plus:'M12 4v16M4 12h16',layers:'m2 8 10-5 10 5-10 5-10-5Zm0 5 10 5 10-5M2 18l10 5 10-5',check:'m4 12 5 5L20 6',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0m-9-5v5l3 2',folder:'M3 7V5h7l2 2h9v13H3z',list:'M8 6h13M8 12h13M8 18h13M3 6h1m-1 6h1m-1 6h1'};
const icon=k=>'<svg aria-hidden="true" class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+symbols[k]+'"/></svg>';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const brand=()=>'<a href="/" class="brand" aria-label="UniPulse — на главную" title="На главную"><span class="brandmark">'+icon('pulse')+'</span>UniPulse</a>';
const btn=(text,action,shape='',k='')=>'<button type="button" class="btn '+shape+'" data-action="'+action+'">'+(k?icon(k):'')+esc(text)+'</button>';
const me=()=>state.user.role, staff=()=>me()!=='student';
const labels={open:'Открыта',work:'В работе',closed:'Решена'};
const dates=(t,opts)=>new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',...opts}).format(new Date(t));
const date=t=>dates(t,{day:'numeric',month:'short'}), time=t=>dates(t,{hour:'2-digit',minute:'2-digit'});
const number=n=>Number(n).toLocaleString('ru-RU');
const placeLabel=p=>[p.building,p.room?'ауд. '+p.room:''].filter(Boolean).join(' · ');
const locationOf=t=>(t.places||[]).map(placeLabel).join(' / ');
function locationCell(t){
  return (t.places||[]).map(p=>{
    return '<div>'+(p.building?'<span>'+esc(p.building)+'</span>':'')+(p.room?'<small>Аудитория '+esc(p.room)+'</small>':'')+'</div>';
  }).join('');
}
function clarifyBuilding(form){
  const field=form.elements.building, text=form.elements.text.value;
  const choices=UniPulseLocations.options(field.value,text);
  if(!choices.length || form.dataset.locationChoice===JSON.stringify([field.value,text]))return false;
  const question=form.querySelector('.formstatus');
  question.textContent='На какой улице находится этот корпус?';
  const actions=document.createElement('span');
  actions.className='actions';
  for(const name of [...choices,'Уточню позже']){
    const option=document.createElement('button');
    option.type='button';option.className='btn';option.textContent=name;
    option.onclick=()=>{
      if(choices.includes(name))field.value=name;
      form.dataset.locationChoice=JSON.stringify([field.value,text]);
      form.requestSubmit();
    };
    actions.append(option);
  }
  question.append(actions);actions.firstChild.focus();
  return true;
}
const ticketNo=t=>'UP / '+String(t.id).padStart(4,'0');
let state,config,key=sessionStorage.getItem('unipulse.key')||'',view='overview',filter='all',page=1,query='',activeId=0,busy=false,revision='',noticeTimer,refreshSeq=0;
function notify(msg){const n=document.querySelector('#toast');n.textContent=msg;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>n.textContent='',5500);}
async function request(path,data,raw=false){
  const res=await fetch('/api/'+path,{method:data===undefined?'GET':'POST',headers:{Authorization:'Bearer '+key,...(data===undefined?{}:{'Content-Type':'application/json'})},body:data===undefined?undefined:JSON.stringify(data),cache:'no-store'});
  if(!res.ok){const obj=await res.json();const err=Error(obj.error||'Ошибка запроса');err.status=res.status;throw err;}
  return raw?res.text():res.json();
}
function download(name,text){const link=document.createElement('a');link.href=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}));link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),3000);}
function panel(title,content,options={}){
  if(modal.open)modal.close();
  modal.className=options.drawer?'drawer':options.appeal?'appeal-dialog':'';
  modal.innerHTML='<header class="dialoghead"><div>'+(options.label?'<small>'+esc(options.label)+'</small>':'')+'<h2>'+esc(title)+'</h2></div><button class="iconbtn" data-action="cancel" aria-label="Закрыть">'+icon('close')+'</button></header>'+content;
  if(options.appeal){
    const titleElement=modal.querySelector('h2');
    titleElement.tabIndex=-1;
    titleElement.autofocus=true;
  }
  modal.showModal();
}
function dateSpan(t){return date(t.first)+' · '+time(t.first)+(t.last!==t.first?' — '+(date(t.first)!==date(t.last)?date(t.last)+' ':'')+time(t.last):'');}
let importReport=null;
function landing(){
  state=null;revision='';
  const line=config.line,dial=line?.number?'tel:'+line.number:line?.uri;
  const primary=key?btn('Открыть мой кабинет','resume','primary','chev'):btn('Войти','login','primary','chev');
  app.innerHTML='<div class="front"><header>'+brand()+'<div class="actions"><span>ЧГУ · Центр обращений</span>'+primary+'</div></header><main><section class="frontIntro"><div class="eyebrow">Сервис для студентов и сотрудников</div><h1>Что случилось<br>в университете?</h1><p>Опишите проблему своими словами. UniPulse найдёт связанные обращения и передаст задачу ответственному.</p><div class="actions">'+btn('Написать обращение','text','primary','chev')+(config.showcase?btn('Открыть демоверсию','roles')+'<a class="btn" href="/?section=case">Все обращения из кейса</a>':'')+'</div></section><section class="frontVoice"><div class="waveart" aria-hidden="true">'+[2,4,3,7,5,11,8,15,10,6,12,8,5,7,3,4,2].map(n=>'<i style="height:'+n*4+'px"></i>').join('')+'</div><h2>Голосовая линия</h2><p>Назовите место и опишите проблему. Сотрудник получит расшифровку звонка.</p>'+(dial?'<a class="dial" href="'+esc(dial)+'">'+esc(line.number||'Внутренний '+line.extension)+'</a><small>'+esc(line.number?'Телефон университета':'Для SIP-телефона · '+line.uri.split('@')[1])+'</small>':'')+((config.showcase||key)?btn('Описать проблему голосом','voice'):'')+'</section></main></div>';
}
async function showCase(){
  const groups=await request('case');
  const total=groups.reduce((sum,g)=>sum+g.sources.length,0);
  app.innerHTML='<main class="caseoverview">'+brand()+'<h1>Все обращения из кейса</h1><p>Исходных обращений: '+total+' · Задач: '+groups.length+'</p><label class="field">Поиск по обращениям<input type="search" id="case-query" placeholder="ID, проблема или подразделение"></label><p class="hint" id="case-count" aria-live="polite"></p><div id="case-groups"></div></main>';
  const list=document.querySelector('#case-groups');
  const entries=groups.map(g=>{
    const task=ticketNo(g);
    const element=document.createElement('details');
    element.className='panel casegroup';
    element.innerHTML='<summary><strong>'+esc(g.title)+'</strong><span>'+esc(task)+' · '+esc(g.dept)+' · '+esc(labels[g.status])+' · Обращений: '+g.sources.length+'</span></summary>'+g.sources.map(a=>'<div class="source"><small>'+esc(a.id)+' · '+esc(date(a.time)+' '+time(a.time))+' '+esc(placeLabel(a))+'</small>'+esc(a.text)+'</div>').join('');
    list.append(element);
    return {element,search:[task,'UP-'+g.id,g.title,g.dept,...g.sources.map(a=>[a.id,a.text,placeLabel(a)].join(' '))].join(' ').toLowerCase()};
  });
  if(!total)list.textContent='Обращения появятся здесь после импорта файла кейса.';
  document.querySelector('#case-query').oninput=e=>{
    const query=e.target.value.trim().toLowerCase();
    let found=0;
    for(const entry of entries){
      entry.element.hidden=!entry.search.includes(query);
      if(!entry.element.hidden)found++;
    }
    document.querySelector('#case-count').textContent=query?'Найдено задач: '+found:'';
  };
}
let composingAfterLogin=false;
function composeFromHome(){
  composingAfterLogin=false;
  if(me()==='admin'){notify('Для подачи обращения выберите кабинет студента или сотрудника.');return;}
  if(['student','teacher'].includes(me())){
    view='overview';shell();document.querySelector('[data-form="appeal"] textarea')?.focus();
  }else openAppealForm();
}
function rolesMenu(){
  const names=config.roles;
  const cases=config.showcase?'<h3>Кабинеты стенда</h3><div class="rolegrid">'+Object.entries(names).map(([v,n])=>'<button class="rolebtn" data-role="'+v+'">'+esc(n)+'</button>').join('')+'</div>':'';
  panel('Вход в UniPulse','<div class="dialogbody">'+cases+btn('Войти по почте','login')+'</div>');
}
async function enter(role,dept){
  const info=await request('enter',{role,dept});await signed(info);
}
async function signed(info){
  importReport=null;history.replaceState(null,'','#cabinet');
  refreshSeq++;key=info.key;sessionStorage.setItem('unipulse.key',key);
  if(modal.open)modal.close();
  if(info.user.temporary){login(true);return;}
  query='';view='overview';filter=defaultFilter(info.user.role);page=1;state=null;revision='';savedReceipt='';campusPlace='';campusRoom='';
  await refresh(true);
  if(composingAfterLogin)composeFromHome();
}
function login(change=false){
  app.innerHTML='<main class="panel login">'+brand()+'<h2>'+(change?'Постоянный пароль':'Вход по университетской почте')+'</h2><form data-form="'+(change?'password':'login')+'">'+(!change?'<label class="field">Почта<input name="email" type="email" autocomplete="username" required></label>':'')+'<label class="field">'+(change?'Новый пароль':'Пароль')+'<input type="password" name="password" autocomplete="'+(change?'new-password':'current-password')+'" required '+(change?'minlength="10"':'')+'></label><div class="actions"><button class="btn primary">'+(change?'Сохранить':'Войти')+'</button>'+(!change&&config?.showcase?btn('Кабинеты стенда','roles'):'')+'</div><p class="formstatus note" role="status"></p></form></main>';
}
const defaultFilter=()=>'all';
function headline(){
  if(view==='hotline')return 'Горячая линия';
  if(view==='campus')return 'Места обращений';
  if(view==='import')return 'Импорт обращений';
  if(view==='archive')return 'Решённые заявки';
  if(view==='roster')return 'Список студентов';
  return headlineForRole(me());
}
function headlineForRole(role){
  return {student:'Мои обращения',teacher:'Мои обращения',owner:'Мои задачи',lead:'Обзор факультета',admin:'Пользователи и доступ'}[role];
}
function navLink(v,label,sym){return '<button class="nav '+(view===v?'active':'')+'" data-view="'+v+'" title="'+esc(label)+'" aria-label="'+esc(label)+'">'+icon(sym)+esc(label)+'</button>';}
function shell(){
  const role=me(),personal=['student','teacher'].includes(role);
  const nav=role==='admin'?navLink('overview','Пользователи','users')+navLink('roster','Импорт студентов','upload')+navLink('hotline','Горячая линия','pulse'):
    navLink('overview',headlineForRole(role),personal?'inbox':'grid')+
    (!personal?navLink('campus','Места обращений','campus')+navLink('archive','Решённые','archive'):'')+
    (staff()?navLink('import','Импорт CSV','upload'):'');
  app.innerHTML='<div class="shell"><aside class="side">'+brand()+'<div class="workspace"><span class="seal">'+icon('campus')+'</span><span>ЧГУ<small>Центр обращений</small></span></div><nav aria-label="Разделы">'+nav+'</nav><div class="sidefoot"><button class="userbox" data-action="roles" title="Сменить кабинет"><span class="avatar">'+esc(state.roles[role].slice(0,1))+'</span><span>'+esc(state.user.name)+'<small>'+(config.showcase?'Кабинеты стенда':'Учётная запись')+'</small></span>'+icon('switch')+'</button></div></aside><div class="main"><header class="topbar"><div class="crumb">'+icon('campus')+'<span>ЧГУ</span><span>/</span><strong>'+esc(headline())+'</strong></div><div class="live"><i></i>На связи</div></header><main class="content" id="content"></main></div></div>';
  renderPage();
}
let savedReceipt='', campusPlace='',campusRoom='';
function openAppealForm(){
  panel('Новое обращение',submitForm(true),{appeal:true});
}
function submitForm(inDialog=false){
  return '<form class="appeal-form" data-form="appeal">'+(inDialog?'':'<h2>Сообщить о проблеме</h2>')+'<label class="field">Что произошло?<textarea name="text" required maxlength="6000" placeholder="Опишите проблему своими словами"></textarea></label><div class="grid2"><label class="field">Корпус<input name="building" maxlength="160" placeholder="Если известен"></label><label class="field">Аудитория<input name="room" maxlength="32" placeholder="Например, 305"></label></div><button class="btn primary">Отправить обращение</button> '+btn('Голосом','voice')+'<p class="formstatus note" role="status">'+esc(savedReceipt)+'</p></form>';
}
function hero(){
  const rows=state.tickets,open=rows.filter(t=>t.status!=='closed'),hist=state.activity||[];
  if(me()==='owner'){
    const inProgress=open.filter(t=>t.status==='work').length;
    return '<div class="taskcounts">'+[
      ['inbox','Ожидают начала',open.length-inProgress],
      ['clock','В работе',inProgress]
    ].map(([symbol,label,count])=>'<div class="stat"><span class="seal">'+icon(symbol)+'</span><span>'+label+'</span><span class="value">'+number(count)+'</span></div>').join('')+'</div>';
  }
  const blocks=hist.slice(-32), max=Math.max(1,...blocks.map(h=>h.n));
  const chart='<div class="chart"><div class="bars" aria-label="Обращения по дням">'+blocks.map(h=>'<span title="'+esc(h.d+' · '+h.n)+'" style="height:'+Math.max(1,h.n*100/max)+'%"></span>').join('')+'</div><div class="axis"><span>'+esc(blocks.length?date(blocks[0].d):'')+'</span><span>'+esc(blocks.length?date(blocks.at(-1).d):'')+'</span></div></div>';
  return '<div class="hero"><section class="signal"><div><h2>Всего обращений</h2><div class="big">'+number(rows.reduce((v,t)=>v+t.count,0))+'</div><small>За весь период</small></div>'+chart+'</section><div class="stats">'+[[icon('layers'),'Открытые задачи',open.length],[icon('clock'),'В работе',open.filter(t=>t.status==='work').length]].map(([i,s,n])=>'<div class="stat"><span class="seal">'+i+'</span><span>'+s+'</span><span class="value">'+number(n)+'</span></div>').join('')+'</div></div>';
}
const tabNames={all:'Все',multiple:'Группы',single:'Одиночные',work:'В работе'};
function list(){
  const tabs=me()==='owner'?{all:'Все мои задачи',new:'Ожидают начала',work:'В работе'}:tabNames;
  const title=view==='archive'?'История решений':me()==='owner'?'Назначенные вам задачи':'Заявки';
  return '<section class="panel"><div class="panelhead"><h2>'+title+'</h2><label class="search">'+icon('search')+'<input id="query" type="search" aria-label="Поиск по заявкам" value="'+esc(query)+'" placeholder="Поиск по заявкам"></label></div>'+(view==='archive'?'':'<div class="tabs">'+Object.entries(tabs).map(([k,n])=>'<button class="tab '+(filter===k?'active':'')+'" data-filter="'+k+'">'+n+'</button>').join('')+'</div>')+'<div id="rows"></div></section>';
}
function badge(t){
  return '<span class="pill '+t.status+'">'+labels[t.status]+'</span>';
}
function table(){
  const root=document.querySelector('#rows');if(!root)return;
  const found=state.tickets.filter(t=>{
    if((view==='archive')!==(t.status==='closed'))return false;
    if(view!=='archive'&&((filter==='multiple'&&t.count<2)||(filter==='single'&&t.count!==1)||(filter==='new'&&t.status!=='open')||(filter==='work'&&t.status!=='work')))return false;
    return [t.theme,t.category,locationOf(t),ticketNo(t),'UP-'+t.id,...(t.aliases||[]).flatMap(id=>[ticketNo({id}),'UP-'+id]),state.depts[t.dept]].join(' ').toLowerCase().includes(query.trim().toLowerCase());
  });
  const pages=Math.max(1,Math.ceil(found.length/9));page=Math.min(pages,page);
  const lines=found.slice((page-1)*9,page*9).map(t=>'<tr data-ticket="'+t.id+'"><td><button class="labelbtn" data-ticket="'+t.id+'">'+esc(t.theme)+'</button><small>'+esc(ticketNo(t))+' · '+esc(dateSpan(t))+'</small></td><td class="locationcol">'+locationCell(t)+'</td><td class="num">'+number(t.count)+'</td><td>'+badge(t)+'</td><td>'+icon('chev')+'</td></tr>').join('');
  root.innerHTML=lines?'<div class="listwrap"><table><thead><tr><th>Проблема</th><th class="locationcol">Место</th><th>Обращения</th><th>Статус</th><th></th></tr></thead><tbody>'+lines+'</tbody></table></div><div class="panelfoot"><span>Найдено: '+found.length+'</span><div class="pager"><button class="iconbtn" data-action="prev" aria-label="Назад" '+(page===1?'disabled':'')+'>'+icon('back')+'</button>'+page+' / '+pages+'<button class="iconbtn" data-action="next" aria-label="Далее" '+(page===pages?'disabled':'')+'>'+icon('chev')+'</button></div></div>':'<div class="empty">Подходящих заявок пока нет.</div>';
}
function imports(roster=false){
  return '<section class="panel block"><h2>'+(roster?'Добавить студентов по списку':'Добавить обращения')+'</h2><p>'+(roster?'CSV должен содержать столбцы email и faculty. После создания аккаунтов скачайте временные пароли.':'Выберите CSV в кодировке UTF-8. Обязательные столбцы — appeal_id, created_at и text. Корпус и аудитория могут быть пустыми.')+'</p><form data-form="'+(roster?'roster':'import')+'"><div class="upload"><label class="field">Файл CSV<input type="file" name="file" required accept=".csv,text/csv"></label></div><div class="actions" style="margin-top:16px"><button class="btn primary">'+(roster?'Добавить студентов':'Импортировать и обработать')+'</button></div><p class="formstatus note" role="status"></p></form></section>';
}
function renderPage(){
  const root=document.querySelector('#content'), role=me(), personal=['student','teacher'].includes(role);
  const summary=view==='overview'?(personal?'Ваши сообщения и ход решения':role==='owner'?state.depts[state.user.dept]:role==='admin'?'Роли сотрудников, подразделения и списки студентов':'Открытые проблемы университета'):view==='archive'?'Завершённые задачи и результаты работы':'';
  const actions=view==='hotline'?'':role==='admin'?btn('Импорт студентов','openRoster','','upload')+btn('Экспорт пользователей','exportUsers','','download')+btn('Добавить сотрудника','newAccount','primary','plus'):
    (staff()?(view!=='import'?btn('Импорт CSV','openImport','','upload'):'')+btn('Экспорт CSV','export','','download'):'')+
    (staff()&&!personal&&view==='overview'?btn('Написать обращение','manual','primary','plus'):'');
  root.innerHTML='<div class="pagehead"><div><h1>'+headline()+'</h1>'+(summary?'<p>'+esc(summary)+'</p>':'')+'</div><div class="actions">'+actions+'</div></div>';
  if(view==='overview'&&importReport){
    root.insertAdjacentHTML('beforeend','<section class="importResult"><strong>Последний импорт</strong><span>Новых обращений · '+importReport.added+'</span><span>Создано задач · '+importReport.created+'</span><span>Связано · '+importReport.linked+'</span><span>Повторов · '+importReport.duplicates+'</span><span>Обработано через Zukko · '+importReport.cloud+'</span><span>Локально · '+importReport.local+'</span></section>');
  }
  if(view==='overview' && importReport?.unrouted?.length){
    root.insertAdjacentHTML('beforeend','<details class="notice"><summary>Недостаточно данных для назначения · '+importReport.unrouted.length+'</summary><p>Строки CSV: '+importReport.unrouted.map(esc).join(', ')+'</p></details>');
  }
  if(role==='owner'&&view==='overview'&&state.alerts?.length)root.insertAdjacentHTML('beforeend','<details class="notice"><summary>Изменения назначений</summary>'+state.alerts.map(x=>'<p>'+esc(x.message)+'</p>').join('')+'</details>');
  if(role==='owner' && state.preview){
    root.insertAdjacentHTML('beforeend','<label class="previewdept">Кабинет подразделения <select id="preview-dept">'+Object.entries(state.depts).map(([k,v])=>'<option value="'+esc(k)+'" '+(k===state.user.dept?'selected':'')+'>'+esc(v)+'</option>').join('')+'</select></label>');
  }
  if(view==='hotline'&&role==='admin'){
    root.insertAdjacentHTML('beforeend','<section class="panel block"><h2>Номер голосового помощника</h2><p>Укажите телефон, входящие звонки с которого ваша АТС передаёт в UniPulse.</p><form data-form="hotline"><label class="field">Номер с кодом страны<input name="number" type="tel" autocomplete="off" maxlength="32" value="'+esc(state.hotline)+'" placeholder="+7 (___) ___-__-__"></label><p class="hint">'+(state.line?'Маршрут для АТС: '+esc(state.line.uri)+'. АТС может передать внутренний или привязанный номер.':'SIP-линия сейчас недоступна.')+'</p><button class="btn primary">Сохранить номер</button><p class="formstatus note" role="status"></p></form></section>');
    return;
  }
  if(view==='import'||view==='roster'){root.insertAdjacentHTML('beforeend',imports(view==='roster'));return;}
  if(role==='admin'){
    const ai=state.ai;
    const outcomes={untested:'Ожидает первого обращения',ok:'Последний запрос выполнен',key:'Проверьте ключ',balance:'Проверьте баланс',access:'Проверьте доступ ключа к модели',model:'Проверьте название модели',limit:'Достигнут лимит запросов',invalid:'Модель вернула некорректный ответ',unavailable:'Сервис временно недоступен'};
    const label=ai.mode==='zukko'?'Zukko · '+ai.model+' · '+outcomes[ai.state]:'Локальные модели · ключ Zukko не задан';
    root.insertAdjacentHTML('beforeend','<section class="panel block"><h2>ИИ обработки обращений</h2><p>'+esc(label)+'</p></section>'+userList());return;
  }
  if(view==='campus'){root.insertAdjacentHTML('beforeend',campus());return;}
  if(personal){
    root.insertAdjacentHTML('beforeend','<div class="split">'+submitForm()+'<section class="panel block"><h2>История обращений</h2><div id="history"></div></section></div>');personalHistory();return;
  }
  root.insertAdjacentHTML('beforeend',(view==='overview'?hero():'')+list());table();
}
function userList(){
  const rows=state.users.map(u=>'<tr><td><button class="labelbtn" data-email="'+esc(u.email)+'">'+esc(u.name)+'</button><small>'+esc(u.email)+'</small></td><td>'+esc(state.roles[u.role])+'</td><td>'+esc([u.faculty,state.depts[u.dept]].filter(Boolean).join(' · '))+'</td></tr>');
  return '<section class="panel"><div class="panelhead"><h2>Пользователи</h2><small>'+state.users.length+'</small></div><div class="listwrap"><table><thead><tr><th>Имя и почта</th><th>Роль</th><th>Факультет или подразделение</th></tr></thead><tbody>'+rows.join('')+'</tbody></table></div></section>';
}
function accountForm(email){
  const u=state.users.find(x=>x.email===email)||{};
  const roles=Object.entries(state.roles).filter(([r])=>r!=='student'||u.role==='student');
  const field=(label,name,val,extra='')=>'<label class="field">'+label+'<input name="'+name+'" value="'+esc(val||'')+'" '+extra+'></label>';
  panel(email?'Настроить доступ':'Добавить сотрудника','<form data-form="account" data-edit="'+(!!email)+'">'+
    field('Имя','name',u.name,'required maxlength="120"')+field('Почта','email',u.email,'type="email" required '+(email?'readonly':''))+
    '<label class="field">Роль<select name="role" required>'+roles.map(([k,v])=>'<option value="'+k+'" '+(u.role===k?'selected':'')+'>'+esc(v)+'</option>').join('')+'</select></label>'+
    field('Факультет','faculty',u.faculty,'maxlength="120"')+'<label class="field">Подразделение<select name="dept"><option value="">Без привязки</option>'+Object.entries(state.depts).map(([k,v])=>'<option value="'+k+'" '+(u.dept===k?'selected':'')+'>'+esc(v)+'</option>').join('')+'</select></label><button class="btn primary">Сохранить</button><p class="formstatus note" role="status"></p></form>');
}
function campus(){
  const groups=new Map();
  for(const t of state.tickets.filter(t=>t.status!=='closed')){
    for(const p of t.places){
      const key=p.building?'b:'+p.building:'r:'+p.room;
      if(!groups.has(key))groups.set(key,{label:p.building||'Аудитория '+p.room,rooms:new Set(),tasks:new Map(),count:0});
      const g=groups.get(key);
      g.count+=p.count;g.tasks.set(t.id,t);if(p.room)g.rooms.add(p.room);
    }
  }
  const sorted=[...groups].sort((a,b)=>b[1].count-a[1].count||a[1].label.localeCompare(b[1].label,'ru'));
  if(!groups.has(campusPlace)){campusPlace=sorted[0]?.[0]||'';campusRoom='';}
  const current=groups.get(campusPlace);
  if(!current)return '<section class="panel empty">Пока нет открытых задач с указанным местом.</section>';
  const cards=sorted.map(([key,g])=>'<button class="placecard '+(key===campusPlace?'selected':'')+'" data-place="'+esc(key)+'"><span class="seal">'+icon('campus')+'</span><span><strong>'+esc(g.label)+'</strong><small>Задач: '+g.tasks.size+' · Обращений: '+g.count+'</small></span></button>').join('');
  const rooms=[...current.rooms].sort((a,b)=>a.localeCompare(b,'ru',{numeric:true}));
  if(!current.rooms.has(campusRoom))campusRoom='';
  const tabs=rooms.length?'<div class="roomtabs">'+['',...rooms].map(r=>'<button data-room="'+esc(r)+'" class="roomtag '+(r===campusRoom?'selected':'')+'">'+esc(r?'Ауд. '+r:'Все')+'</button>').join('')+'</div>':'';
  const tasks=[...current.tasks.values()].filter(t=>!campusRoom||t.places.some(p=>p.room===campusRoom&&(p.building?'b:'+p.building:'r:'+p.room)===campusPlace));
  return '<div class="campuslayout"><section class="panel block"><h2>Корпуса и аудитории</h2><div class="places">'+cards+'</div></section><section class="panel block placetasks"><small>Открытые задачи</small><h2>'+esc(current.label)+'</h2>'+tabs+tasks.map(t=>'<button class="entry" data-ticket="'+t.id+'"><strong>'+esc(t.theme)+'</strong><small>'+esc(ticketNo(t))+' · '+esc(labels[t.status])+'</small></button>').join('')+'</section></div>';
}
function personalHistory(){
  const el=document.querySelector('#history');if(!el)return;
  el.innerHTML=state.tickets.map(t=>'<button class="entry" data-ticket="'+t.id+'"><strong>'+esc(t.theme)+'</strong><small>'+esc(ticketNo(t))+' · '+esc(date(t.last))+' · '+labels[t.status]+(t.questions?.some(q=>!q.answer)?' · Требуется уточнение':'')+'</small></button>').join('')||'<p class="hint">Здесь появится ваше первое обращение.</p>';
}
async function refresh(force=false){
  const seq=++refreshSeq,info=await request('state');if(seq!==refreshSeq)return;
  const old=state;state=info;const stamp=info.users?JSON.stringify([info.users,info.ai]):info.tickets.map(t=>[t.id,t.theme,t.count,t.status,t.dept,t.delegated,t.suggested,t.ownerName,JSON.stringify(t.questions)].join('/')).join(',');
  if(old&&old.user.role!==info.user.role)view='overview';
  if(!old||old.user.role!==info.user.role)filter=defaultFilter(info.user.role);
  if(!old||force||old.user.role!==info.user.role){shell();}
  else if(stamp!==revision && !busy&&!modal.open){
    if(['student','teacher'].includes(me()))personalHistory();
    else if(view==='overview'||view==='archive'||view==='campus'){
      const cur=document.activeElement?.id==='query';
      renderPage();if(cur)document.querySelector('#query')?.focus();
    }
  }
  revision=stamp;
}
function formControl(kind,title,options,button){return '<form data-form="update" data-kind="'+kind+'" class="detailform"><label class="field">'+title+options+'</label><button class="btn">'+button+'</button><p class="formstatus note" role="status"></p></form>';}
function drawer(id){
  const t=state.tickets.find(x=>x.id===id);if(!t)return;
  activeId=id;
  const active=t.status!=='closed',oper=me()==='owner';
  const info=[['Категория',t.category],['Место',locationOf(t)],['Период',dateSpan(t)],['Обращений',t.count],['Статус',labels[t.status]]];
  let html='<div class="dialogbody"><div class="meta">'+info.filter(([,v])=>v).map(([k,v])=>'<div><small>'+k+'</small><strong>'+esc(v)+'</strong></div>').join('')+'</div>';
  for(const q of t.questions||[]){
    html+='<section class="notice"><strong>Уточнение по обращению</strong><p>'+esc(q.question)+'</p>'+(q.answer?'<p>'+esc(q.answer)+'</p>':'<small>Ожидает ответа автора</small>')+'</section>';
  }
  if(active && ['student','teacher'].includes(me())&&t.questions?.some(q=>!q.answer))html+=formControl('answer','Ваш ответ','<textarea name="value" required maxlength="800"></textarea>','Ответить');
  if(active && ['owner','lead'].includes(me()))html+='<section class="section"><h3>Что сделать</h3><p>'+esc(t.nextStep)+'</p></section>';
  if(t.count>1)html+='<section class="section"><h3>Основание для проверки</h3><p>В группе '+number(t.count)+' обращения. Период сообщений — '+esc(dateSpan(t))+'. '+(t.room?'В группе указана аудитория '+esc(t.room)+'. ':'')+'Общую причину проверяет ответственный.</p></section>';
  html+='<details class="section" id="originals"><summary>Показать исходные обращения</summary><div id="source-list"></div></details>';
  html+='<section class="section"><small>Ответственное подразделение</small><h3>'+esc(state.depts[t.dept]||'Недостаточно данных для назначения')+'</h3>'+(t.ownerName?'<p>Ответственный · '+esc(t.ownerName)+'</p>':'')+'</section>';
  if(t.delegated)html+='<p class="note">Ответственный направил специалиста</p>';
  if(active&&oper&&!t.delegated)html+=btn('Направить специалиста','delegate');
  if(active&&oper&&t.status==='open')html+=btn('Взять в работу','start','','check');
  if(active&&oper)html+=formControl('close','Что сделано для решения?','<textarea name="value" maxlength="800" required placeholder="Коротко опишите результат"></textarea>','Завершить работу');
  if(!active)html+='<section class="notice"><strong>Результат решения</strong><p>'+esc(t.resolution)+'</p></section>';
  panel(t.theme,html+'</div>',{drawer:true,label:ticketNo(t)});
  document.querySelector('#originals').addEventListener('toggle',async e=>{
    if(!e.target.open)return;
    const dest=document.querySelector('#source-list');dest.textContent='Загрузка…';
    try{dest.innerHTML=sourceHTML(await request('source?id='+id));}catch(err){dest.textContent=err.message;}
  });
}
function sourceHTML(items){return items.map(a=>'<div class="source"><small>'+esc(({phone:'По телефону',microphone:'Через микрофон',web:'С сайта',csv:'Импорт CSV'})[a.channel]||'Обращение')+' · '+esc(a.id)+' · '+esc(date(a.time)+' '+time(a.time))+'</small>'+esc(a.text)+'</div>').join('');}
function exportPanel(){
  panel('Скачать отчёт','<form data-form="export"><p class="hint">В отчёт войдут доступные вам задачи. Для решённых учитывается дата закрытия.</p><div class="grid2"><label class="field">С даты<input name="from" type="date"></label><label class="field">По дату<input name="to" type="date"></label></div><label class="field">Статус<select name="status"><option value="all">Все, включая решённые</option><option value="closed">Только решённые</option><option value="open">Открытые</option><option value="work">В работе</option></select></label><button class="btn primary">Скачать CSV</button><p class="formstatus note" role="status"></p></form>');
}
async function change(action,value=''){await request('update',{id:activeId,action,value});await refresh(true);modal.close();notify('Изменения сохранены');}
document.addEventListener('click',async event=>{
  const el=event.target.closest('button,[data-ticket]');if(!el||busy)return;
  try{
    if(el.dataset.email){accountForm(el.dataset.email);return;}
    if(el.hasAttribute('data-place')){campusPlace=el.dataset.place;campusRoom='';renderPage();return;}
    if(el.hasAttribute('data-room')){campusRoom=el.dataset.room;renderPage();return;}
    if(el.dataset.role){await enter(el.dataset.role);return;}
    if(el.dataset.ticket){drawer(Number(el.dataset.ticket));return;}
    if(el.dataset.view){view=el.dataset.view;page=1;query='';filter=defaultFilter(me());shell();return;}
    if(el.dataset.filter){filter=el.dataset.filter;page=1;renderPage();return;}
    const action=el.dataset.action;
    if(action==='cancel')modal.close();
    if(action==='prev'||action==='next'){page+=action==='prev'?-1:1;table();}
    if(action==='roles')rolesMenu();
    if(action==='resume'){history.replaceState(null,'','#cabinet');try{await refresh(true);}catch(e){if(e.status===401)expired();else throw e;}}
    if(action==='text'){
      if(!key){composingAfterLogin=true;if(config.showcase)await enter('student');else login();return;}
      try{history.replaceState(null,'','#cabinet');await refresh(true);composeFromHome();}
      catch(e){if(e.status!==401)throw e;composingAfterLogin=true;expired();}
    }
    if(action==='voice'){config=await request('config');voiceDialog();}
    if(action==='login'){if(key)await request('logout',{}).catch(()=>{});sessionStorage.removeItem('unipulse.key');key='';state=null;if(modal.open)modal.close();login();}
    if(action==='newAccount')accountForm();
    if(action==='openRoster'){view='roster';shell();}
    if(action==='exportUsers')download('UniPulse-users.csv',await request('users-export',undefined,true));
    if(action==='export')exportPanel();
    if(action==='add')panel('Добавить обращения','<div class="dialogbody">'+btn('Написать обращение','manual','','plus')+btn('Импортировать CSV','openImport','','upload')+'</div>');
    if(action==='manual')openAppealForm();
    if(action==='openImport'){if(modal.open)modal.close();view='import';shell();}
    if(['start','delegate'].includes(action))await change(action);
  }catch(e){if(modal.open){let n=modal.querySelector('.dialogerror');if(!n){n=document.createElement('p');n.className='error dialogerror';modal.append(n);}n.textContent=e.message;}else notify(e.message);}
});
document.addEventListener('input',e=>{if(e.target.id==='query'){query=e.target.value;page=1;table();}});
document.addEventListener('submit',async e=>{
  const form=e.target;if(!form.dataset.form)return;e.preventDefault();if(busy)return;
  if(form.dataset.form==='appeal' && clarifyBuilding(form))return;
  busy=true;
  const data=new FormData(form),type=form.dataset.form,status=form.querySelector('.formstatus'),submit=form.querySelector('button:not([type=button])');if(submit)submit.disabled=true;
  if(status)status.textContent=['appeal','import'].includes(type)?'Идёт анализ обращений…':'Сохраняем…';
  try{
    if(type==='login'){await signed(await request('login',Object.fromEntries(data)));return;}
    if(type==='password'){await request('password',Object.fromEntries(data));await refresh(true);if(composingAfterLogin)composeFromHome();return;}
    if(type==='update'){await change(form.dataset.kind,String(data.get('value')));return;}
    if(type==='export'){download('UniPulse-report.csv',await request('export?'+new URLSearchParams(data),undefined,true));modal.close();notify('Отчёт скачан');return;}
    if(type==='hotline'){
      const updated=await request('hotline',{number:data.get('number')});
      state.hotline=updated.number;state.line=updated.line;config.line=updated.line;
      form.elements.number.value=updated.number;
      status.textContent=updated.number?'Номер сохранён. Теперь он доступен на главной странице.':'Публичный номер убран.';
      if(updated.number&&!updated.line)status.textContent='Номер сохранён. Сейчас SIP-линия недоступна.';
      return;
    }
    if(type==='account'){
      const result=await request('account',{...Object.fromEntries(data),edit:form.dataset.edit==='true'});
      await refresh(true);
      if(result.password)panel('Сотрудник добавлен','<p>Передайте временный пароль сотруднику. При входе он установит свой пароль.</p><code class="pass">'+esc(result.password)+'</code>'+btn('Готово','cancel'));
      else {modal.close();notify('Доступ обновлён');}
      return;
    }
    if(type==='roster'){const result=await request('students',{csv:await data.get('file').text()});download('UniPulse-first-login.csv',result.csv);status.textContent='Аккаунты созданы. Сохраните временные пароли.';return;}
    if(type==='appeal'){form.dataset.requestId||=crypto.randomUUID();data.set('requestId',form.dataset.requestId);}
    const result=type==='import'?await request('import',{csv:await data.get('file').text()}):await request('appeal',Object.fromEntries(data));
    if(modal.open)modal.close();form.reset();
    const message=type==='import'?'Добавлено: '+result.added+'. В существующие заявки: '+result.linked+'. Повторы: '+result.duplicates+'.':'Обращение принято · '+ticketNo({id:result.ticket});
    if(type==='appeal')savedReceipt=message;
    if(type==='import')importReport=result;
    view='overview';filter=defaultFilter(me());page=1;
    await refresh(true);notify(message);
  }catch(err){if(status){status.className='formstatus error';status.textContent=err.message;}if(err.status===401)expired();}
  finally{busy=false;if(submit)submit.disabled=false;}
});
function expired(){
  refreshSeq++;key='';state=null;sessionStorage.removeItem('unipulse.key');if(modal.open)modal.close();login();notify('Сессия истекла. Войдите в кабинет снова.');
}
function checkUpdates(){
  if(!key||!state||busy||modal.open)return;
  refresh().then(()=>{const el=document.querySelector('.live');if(el)el.innerHTML='<i></i>На связи';}).catch(err=>{
    if(err.status===401){expired();return;}
    const el=document.querySelector('.live');if(el)el.textContent='Связь прервана';
  });
}
document.addEventListener('change',e=>{
  if(e.target.id==='preview-dept')enter('owner',e.target.value).catch(err=>notify(err.message));
});
async function init(){
  if(location.protocol==='file:'){app.innerHTML='<main class="login panel"><h2>Запустите UniPulse</h2><p>Откройте «Запустить UniPulse.cmd» в папке проекта. Он запустит сервер и откроет кабинет.</p></main>';return;}
  config=await request('config');
  if(config.roles.specialist && location.port==='4173'){location.replace('http://127.0.0.1:4183/'+location.search);return;}
  const params=new URLSearchParams(location.search),role=params.get('role');
  if(config.showcase && params.get('section')==='case'){await showCase();return;}
  if(config.showcase&&role&&Object.hasOwn(config.roles,role)){history.replaceState(null,'',location.pathname);await enter(role,params.get('dept'));}
  else if(key&&location.hash==='#cabinet'){try{await refresh(true);}catch{sessionStorage.removeItem('unipulse.key');key='';login();}}
  else landing();
  if(params.get('section')==='import'&&state&&staff()){view=me()==='admin'?'roster':'import';shell();}
  if(params.get('section')==='appeal'&&state)openAppealForm();
  setInterval(checkUpdates,2300);
  window.addEventListener('focus',checkUpdates);
}
init().catch(err=>{app.innerHTML='<main class="login panel"><h2>Не удалось открыть кабинет</h2><p>'+esc(err.message)+'</p></main>';});

