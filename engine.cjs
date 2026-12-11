const { parseCSV, topics } = require('./analysis');
const { createEmbedder } = require('./embeddings');
const locations = require('./locations');
const path = require('node:path');
const crypto = require('node:crypto');
const {pipeline, env} = require('@huggingface/transformers');
env.cacheDir = path.join(__dirname,'private','model-cache');
env.localModelPath = env.cacheDir;
env.allowLocalModels = true;
const meaningModel='Xenova/paraphrase-multilingual-mpnet-base-v2';
const meaningRevision='e5d116277351513fd260955ece953ecddde7046e';
env.allowRemoteModels = !['Xenova/multilingual-e5-small',meaningModel].every(model=>
  require('node:fs').existsSync(path.join(env.cacheDir,model,'onnx','model_quantized.onnx')));
const embed = createEmbedder(pipeline);
const embedMeanings=createEmbedder(pipeline,{model:meaningModel,prefix:'',revision:meaningRevision});
const meaningVersion=meaningModel+'@'+meaningRevision+'/1';
function meaningText(text) {
  return normalize(text).replace(/(?:\s*[,·—-]?\s*(?:в\s+)?(?:ауд(?:итори[яиюе])?|каб(?:инете?)?)\.?\s*№?\s*\d{1,3}(?:[-–]\d{1,3})?[а-дa-d]?)(?![\dа-яa-z])/giu,' ').replace(/\s+/g,' ').trim() || normalize(text);
}

function mask(value) {
  const input=String(value||'').normalize('NFC');
  // Keep the public street name only in an address context. Personal names
  // elsewhere in the same report still go through the ordinary masker.
  const street=/(?<=(?:ул\.\s?|улица |улице |проспект |проспекте |бульвар |на ))(?:(?:Льва )?Яшина|(?:Субры )?Кишиевой|(?:Асланбека )?Шерипова|Дудаева|Киевской|М[оу]хамм?[еа]да Али)(?![а-яё])|(?:Льва Яшина|Субры Кишиевой|Асланбека Шерипова|М[оу]хамм?[еа]да Али)(?=,\s*(?:д\.\s*)?\d)/giu;
  let cursor=0, masked='';
  for(const match of input.matchAll(street)){
    if(/(?:меня зовут|мо[её] имя|фио)\s*[:—-]?\s*$/iu.test(input.slice(0,match.index)))continue;
    masked+=maskPrivate(input.slice(cursor,match.index))+match[0];
    cursor=match.index+match[0].length;
  }
  return masked+maskPrivate(input.slice(cursor));
}
function maskPrivate(part){
  return part.replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi,'[почта скрыта]')
    .replace(/(?:снилс|паспорт(?:ные данные)?|номер карты|студенческий билет|телеграм|telegram)\s*[:№-]?\s*[@\wа-яё\d][@\wа-яё\d -]{2,45}(?=[,.;!\n]|$)/giu,'[личные данные скрыты]')
    .replace(/(?<![\wа-яё])@[a-z\d_]{4,}(?!\w)/giu,'[контакт скрыт]')
    .replace(/((?:меня зовут|мо[её] имя|фио)\s*[:—-]?\s*)[а-яё-]+(?:\s+(?!у |в |и |не |нет |пропал|сломал)[а-яё-]+){0,2}/giu,'[имя скрыто]')
    .replace(/(?:\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[-\s]*\d{2}[-\s]*\d{2}\b/g,'[телефон скрыт]')
    .replace(/[А-ЯЁ][а-яё-]+\s+[А-ЯЁ][а-яё-]+\s+[А-ЯЁ][а-яё-]+(?:вич|вна|ична)(?![а-яё])/gu,'[ФИО скрыто]')
    .replace(/(?<![А-ЯЁа-яё])[А-ЯЁ][а-яё-]+\s+[А-ЯЁ][а-яё-]+(?:ов|ев|ин|ова|ева|ина|ский|ская|дзе|швили)(?![а-яё])/gu,'[имя скрыто]')
    .replace(/(?<![А-ЯЁа-яё])[А-ЯЁ][а-яё-]+(?:ов|ев|ин|ова|ева|ина|ский|ская|дзе|швили)\s+[А-ЯЁ][а-яё-]+/gu,'[имя скрыто]')
    .replace(/(?:Меня зовут|Мо[её] имя|ФИО)\s*[:—-]?\s*([А-ЯЁ][а-яё-]+(?:\s+[А-ЯЁ][а-яё-]+){0,2})/gu,'[имя скрыто]')
    .replace(/(?<![А-ЯЁа-яё])[А-ЯЁ][а-яё-]+(?:ов|ев|ин|ова|ева|ина|ский|ская)\s+[А-ЯЁ]\.\s*[А-ЯЁ]\./gu,'[ФИО скрыто]');
}
function classify(text,kind=subject(text)) {
  const clean=text.toLowerCase().replace(/ё/g,'е');
  const extra=[
    ['Ремонт розетки','D02',/розетк.*(?:сломан|держится плохо|шатается)|(?:сломан|поврежден|болтается).*розетк/],
    ['Места для зарядки устройств','D10',/точ[кеи]+ заряд|мест.*заряд|к зарядке|доступные розетки|заряжать устройст/],
    ['Температура в помещении','D02',/холодно|радиатор.*не гре|не гре.*батаре/],
    ['Протечка в здании','D02',/протечк|капает|течет.*потол|лужа под потолком/],
    ['Ремонт окна','D02',/сквозняк|ручка окна|оконн.*фурнитур|окно не закрыва/],
    ['Водоснабжение общежития','D06',/общежити.*(?:горяч|вода)|горяч.*вод.*общежити/],
    ['Водоснабжение в корпусе','D02',/помыть руки|в кранах|водоснабжен/],
    ['Освещение в помещении','D02',/темно|нет света|не горят лампы|перегорела.*лампа/],
    ['Не выводится изображение','D12',/проектор|слайд|нет сигнала|нет изображени/],
    ['Работа учебного компьютера','D12',/редактор.*код|запуск.*редактор|черный экран|компьютер.*завис|не запускается компьютер/],
    ['Срок выдачи справки','D04',/справк.*не готов|заказал.*справк|заявк.*на справк|забирать справк|справк.*забир/],
    ['Учебные материалы курса','D03',/методичк|инструкци.*лабораторн|материал.*лабораторн|задани.*по бд|лаборато.*по базам/],
    ['Электронные ресурсы библиотеки','D07',/лань|ланью|учебник|электронное пособие|возврат книг/],
    ['Порядок подачи на матпомощь','D05',/матпомощ|материальн.*помощ|заявлени.*на помощь/],
    ['Перечисление стипендии','D13',/стипенди.*(?:пришл|перечисл|на карту)|(?:пришл|поступл|перечисл).*стипенди/],
    ['Расписание занятий и аттестаций','D03',/расписани|совпали зачет|аттестац|время начала занятий|две разные дисциплины/],
    ['Доступ к электронному кабинету','D11',/юкомплекс|окно входа|после авторизац|личн.*кабинет/],
    ['Неполадки с подключением','D12',/не грузятся сайты|сайты не (?:открыва|загружа)|потеряли подключение|выйти в сеть|нет подключения/],
    ['Задержка выплаты','D13',/не (?:пришл|поступил|перечисл).*(?:деньг|выплат|стипенди)/],
    ['Студенческий проект','D14',/проектн.*деятельност|команд.*проект/],
    ['Студенческая инициатива','D10',/студенческ.*инициатив|предлага[юе]м?.*организовать/],
    ['Вопрос по цифровым сервисам','D01',/информатизац/]
  ];
  if(/общежити/.test(clean)&&/темно|нет света|ламп/.test(clean))return ['Освещение в общежитии','D06'];
  const found=[...extra,...topics].find(([, , pattern])=>pattern.test(clean));
  if(kind==='scholarship' && /(?:не (?:пришл|поступил|перечисл|выплат)|нет (?:выплат|поступлен))/.test(clean))return ['Задержка выплаты','D13'];
  if(kind==='network' && !found)return ['Неполадки с подключением','D12'];
  if(kind==='service-specific' && found?.[1]==='D12')return ['Обращение требует разбора',''];
  return found || ['Обращение требует разбора',''];
}
const cleanLocation = s => (s || '').toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/[‐‑–—]/g,'-').replace(/[\s.,№]+/g,' ').trim();
const roomKey = room => cleanLocation(room).replace(/^(?:аудитория|аудитории|ауд|кабинет|каб)\s*(?=\d)/u,'');
function buildingKey(building) {
  return locations.key(building);
}
// Normalize a working copy only. The masked source remains available for review.
function normalize(text) {
  return text.toLowerCase().replace(/ё/g,'е')
    .replace(/(?<![а-я])(?:инет(?:а)?|интернут|интерент|интернте|интрнет|интернетт)(?![а-я])/gu,'интернет')
    .replace(/(?<![а-яa-z])(?:вифи|вай[- ]?фа(?:й|я|ю|ем)|вафля|wi[\s‐‑–—-]?fi)(?![а-яa-z])/gu,'wi-fi')
    .replace(/(?<![а-я])(?:робит|робет|работат|работет|пашет)(?![а-я])/gu,'работает')
    .replace(/(?<![а-я])(?:ю[ -]?компл(?:екс)?|у[ -]?комплекс)(?![а-я])/gu,'ucomplex');
}
const subjects=[
  ['projector',/проектор|слайды|нет сигнала|hdmi/],
  ['printer',/принтер|не печатает/],
  ['scholarship',/стипенди/],['certificate',/справк/],
  ['library',/вернул.*книг|учебник|электронн.*пособи/],
  ['portal',/ucomplex|электронн.*кабинет/],
  ['schedule',/расписани|две пары|две группы|аттестац/],
  ['materials',/методичк|материал.*лабораторн|инструкци.*лабораторн/],
  ['heating',/отоплен|радиатор|батарея|сидим в куртках|холодно/],
  ['leak',/протечк|капает|течет с потолка/],
  ['water',/в кранах|горячей воды|водоснабжен/],
  ['window',/окно не закрыва|створка|сквозняк|ручка окна/],
  ['door',/дверь|двери|дверная ручка/],['socket',/розетк/],
  ['light',/ламп|освещен|нет света|темно в коридоре/],
  ['queue',/очеред.*(?:касс|столов)|(?:столов|касс).*очеред/],
  ['payment',/оплата картой|терминал.*оплат/],['chair',/стуль|сидень|стул /]
];
const webObject=/сайт|страниц|браузер|вкладк/;
const webFailure=/не (?:откры|груз|загруж|работа|доступ)|не (?:могу|можем|удается|получается) (?:открыть|зайти|загрузить|перейти)|недоступ|не за(?:ходит|йти)|не прогру|перестал[аи]? (?:открыва|загружа)|не отвечает/;
const serviceFault=/парол|авторизац|сертификат|доступ запрещен|отказано в доступе|(?:ошибк[аиу]?|код|http)\s*[:№-]?\s*[45]\d\d(?!\d)|\b[45]\d\d\s+(?:not found|forbidden|internal server)|только (?:этот |один |одна )?(?:сайт|страниц)|(?:другие|остальные) сайты (?:открываются|доступны|работают)|(?:интернет|wi-fi|сеть)\s+(?:(?:точно|уже|нормально|стабильно)\s+)?(?:работает|в норме|исправ[енна]+|есть)(?![а-я])/;
function subject(text) {
  const known=subjects.find(([,pattern])=>pattern.test(text))?.[0]||'';
  if(serviceFault.test(text) || (webObject.test(text) && /(?:не (?:отправ|сохраня|принима|оплач)|ошибк[аиу]? (?:при входе|при оплате)|\bhttps?:\/\/|[\w-]+\.(?:ru|com|org|net)\b)/u.test(text)))return known || 'service-specific';
  const net=/интернет|wi-fi|сеть|(?:нет|доступа к|подключени[ея] к) сети/.test(text);
  const interruption=/(?<![а-я])нет(?![а-я])|не работа|пропал|отвалил|обрыв|исчез|перебо|недоступ|потерял|прерыва|падает|обрыва|отключ|без интернет|невозможно выйти|не подключ|не удается подключ/.test(text);
  if(net && interruption)return 'network';
  if(known)return known;
  if(webObject.test(text) && webFailure.test(text))return 'web-access';
  return '';
}

function similarity(a,b) {
  let score=0;
  for(let i=0;i<a.length;i++)score+=a[i]*b[i];
  return score;
}
const monthStems=['январ','феврал','март','апрел','ма[йяе]','июн','июл','август','сентябр','октябр','ноябр','декабр'];
const monthPattern=new RegExp('(?<![а-я])('+monthStems.join('|')+')[а-я]*','gu');
function incidentFacts(text,time) {
  const months=new Set(), dates=new Set();
  for(const match of text.matchAll(monthPattern)){
    const month=monthStems.findIndex(stem=>new RegExp('^'+stem).test(match[1]))+1;
    months.add(month);
    const day=text.slice(0,match.index).match(/(?:^|\s)([0-3]?\d)\s*$/u);
    if(day)dates.add(Number(day[1])+'/'+month);
  }
  for(const match of text.matchAll(/(?<!\d)([0-3]?\d)\.([01]?\d)(?!\d)/g)){
    if(+match[1]>0 && +match[1]<=31 && +match[2]>0 && +match[2]<=12){
      months.add(+match[2]);dates.add(+match[1]+'/'+(+match[2]));
    }
  }
  const weekday=text.match(/(?:сдавал[иа]?|сдал[иа]?|вернул[иа]?)\s+в\s+(воскресенье|понедельник|вторник|среду|четверг|пятницу|субботу)/u);
  if(time && weekday){
    const names=['воскресенье','понедельник','вторник','среду','четверг','пятницу','субботу'];
    const day=new Date(Date.parse(time)+3*3600000);
    day.setUTCDate(day.getUTCDate()-(day.getUTCDay()-names.indexOf(weekday[1])+7)%7);
    dates.add(day.getUTCDate()+'/'+(day.getUTCMonth()+1));
  }
  const groups=new Set(Array.from(text.matchAll(/(?<![а-яa-z])([а-яa-z]{2,6})[-–](\d{2,3})(?!\d)/gu),m=>m[1]+m[2]));
  const refs=new Set(Array.from(text.matchAll(/(?:заказ|заявк[аиу]|обращени[ея])\s*№\s*(\d+)/gu),m=>m[1]));
  const numbers=new Set(text.match(/(?<!\d)\d{2,4}(?!\d)/g)||[]);
  const working=new Set(Array.from(text.matchAll(/([а-яa-z-]{3,})\s+(?:(?:исправно|нормально)\s+(?:работает|печатает)|работает (?:нормально|исправно)|исправен|исправна)/gu),m=>m[1]));
  const personalAccess=/(?:забыл|потерял|восстановить|сбросить)[а-я\s]{0,20}(?:пароль|пин-код)|(?:пароль|пин-код)[а-я\s]{0,15}(?:забыл|потерял)/u.test(text);
  const services=new Set();
  for(const [key,re] of [['lan',/лань|лани|ланью/],['ucomplex',/ucomplex/],['aid',/матпомощ|материальн[а-я]* (?:помощ|поддержк)/]]){
    if(re.test(text))services.add(key);
  }
  return {months,dates,groups,refs,numbers,services,working,personalAccess};
}
const factKeys=['months','dates','groups','refs'];
const physicalSubjects=new Set(['network','projector','printer','heating','leak','water','window','door','socket','light','chair']);
const overlaps=(a,b)=>a.size>0 && b.size>0 && [...a].some(value=>b.has(value));
function contradictory(a,b) {
  if(factKeys.some(k=>a.facts[k].size && b.facts[k].size && !overlaps(a.facts[k],b.facts[k])))return true;
  if(a.facts.services.size && b.facts.services.size && !overlaps(a.facts.services,b.facts.services))return true;
  if(a.facts.personalAccess || b.facts.personalAccess){
    if(!a.owner || a.owner!==b.owner || a.channel==='csv' || b.channel==='csv' || a.channel==='phone' || b.channel==='phone')return true;
  }
  for(const [first,other] of [[a,b],[b,a]]){
    for(const word of first.facts.working)if(other.normalized.includes(word) && !other.facts.working.has(word))return true;
  }
  return false;
}

// Two independent embeddings compare the reported events. Known observations
// and explicit references supply evidence; a department alone never does.
function semanticSupport(a,b,hours,sameRoom,sameBuilding,e5) {
  if(!a.meaning || !b.meaning || hours>6 || e5<.77)return 0;
  const mpnet=similarity(a.meaning,b.meaning);
  const sameObservation=!!a.observation && a.observation===b.observation;
  const firstIntent=a.observation || a.inferred, secondIntent=b.observation || b.inferred;
  const sharedIntent=!!firstIntent && firstIntent===secondIntent;
  const sharedRef=factKeys.some(key=>overlaps(a.facts[key],b.facts[key])) ||
    [...a.facts.numbers].filter(n=>b.facts.numbers.has(n)).length>=2;
  const sameFaculty=!!a.faculty && a.faculty===b.faculty;
  const located=sameRoom || sameBuilding;
  const immediate=hours<=symptomWindowMs/3600000;
  const strongContext=located || sharedRef;
  const service=overlaps(a.facts.services,b.facts.services);
  if(sameObservation && (strongContext || service) && mpnet>=.45 && e5>=.82){
    return 2.45+.32*mpnet+.23*e5;
  }
  if(hours>2)return 0;
  if(!immediate && !strongContext && !sharedIntent)return 0;
  if(a.observation && b.observation && !sameObservation)return 0;
  let threshold=.88;
  if(strongContext && sameObservation)threshold=.42;
  else if(sharedIntent && (located || sharedRef || service || immediate) && e5>=.84)threshold=.50;
  else if(sharedRef && (a.subject===b.subject || !a.subject || !b.subject))threshold=.58;
  else if(located && (a.route && a.route===b.route) && e5>=.86)threshold=.59;
  else if(located && e5>=.90)threshold=.62;
  else if(sameRoom && immediate && e5>=.89)threshold=.60;
  else if(located && immediate)threshold=sameRoom ? .66 : .73;
  else if(sameObservation && e5>=.86)threshold=.53;
  else if(sameObservation && sameFaculty && immediate)threshold=.61;
  else if(sameFaculty && immediate)threshold=.81;
  if(!immediate)threshold+=.05;
  return mpnet>=threshold ? 2+(mpnet+e5)/2 : 0;
}

// For indirect descriptions, compare the meaning against both a loading failure
// and competing intents. A web symptom still needs a nearby network incident.
const webExamples=[
  'Страница грузится бесконечно, содержимое так и не появилось',
  'В браузере вместо сайтов пустой экран, загрузка висит',
  'Открываю страницу и без конца жду ответа',
  'Я забыл пароль для входа в аккаунт',
  'На сайте неверное расписание занятий',
  'Как найти ссылку на нужную страницу?',
  'На сайте не отправляется форма регистрации',
  'Сайт открывается нормально'
];
let exampleVectors;
function loadWebExamples() {
  exampleVectors??=embed(webExamples.map((text,i)=>({text,appeal_id:i})))
    .catch(error=>{exampleVectors=undefined;throw error;});
  return exampleVectors;
}
function inferWebSymptom(item,examples) {
  if(item.subject || item.route || !webObject.test(item.normalized))return;
  const scores=webExamples.map((_,i)=>similarity(item.vector,examples.get(i)));
  const loading=Math.max(...scores.slice(0,3)), other=Math.max(...scores.slice(3));
  if(loading>=.84 && loading-other>=.025)item.subject='web-access';
}
function prepare(row) {
  const original=String(row.text||'').trim();
  if (!original || original.length>6000) throw Error('Описание должно содержать от 1 до 6000 символов.');
  const rawTime=String(row.created_at||'');
  if(!/^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)?)?$/.test(rawTime)) throw Error('Проверьте формат даты у '+row.appeal_id);
  const iso=rawTime.includes('T')?rawTime:rawTime.replace(' ','T');
  const when=Date.parse(iso.length===10 ? iso+'T00:00:00+03:00' : /(?:Z|[+-]\d\d:\d\d)$/.test(iso)?iso:iso+'+03:00');
  if(!Number.isFinite(when)) throw Error('Проверьте дату у '+row.appeal_id);
  const text=mask(original), normalized=normalize(text);
  const room=mask(row.room || text.match(/(?:ауд(?:итори[яиюе])?\.?|каб(?:инет[еа]?)?\.?|класс[еа]?)\s*№?\s*(\d{1,3}(?:[-–]\d{1,3})?[а-дa-d]?)(?![\dа-яa-z])/iu)?.[1] || text.match(/в\s+(\d{3})[-–]?(?:й|ой|ей)/iu)?.[1] || normalized.match(/(?:^|\s)(\d{2,3})(?:[-–]?[яй]|[-–]ой)?\s+аудитори/iu)?.[1] || normalized.match(/^(\d{2,3})\s*[,.:—-]?\s+(?=(?:не |нет |пропал|слом|отвал|интернет|wi-fi|проектор|ucomplex))/u)?.[1] || text.match(/\b(\d-\d{2})\b/)?.[1] || '');
  const fromText=locations.extract(text);
  const building=mask(row.building && !(locations.options(row.building).length && locations.streetOf(fromText))?row.building:fromText);
  const kind=subject(normalized);
  const [theme,route]=classify(normalized,kind);
  return {id:row.appeal_id,text,normalized,subject:kind,time:new Date(when).toISOString(),room,building,theme,route,
    fingerprint:crypto.createHash('sha256').update(JSON.stringify([row.manual?null:row.created_at,original,row.room||'',row.building||''])).digest('hex')};
}
function pair(a,b) {
  const hours=Math.abs(Date.parse(a.time)-Date.parse(b.time))/3600000;
  if(hours>12) return 0;
  const room=roomKey(a.room), br=roomKey(b.room), site=buildingKey(a.building), bs=buildingKey(b.building);
  if ((room && br && room!==br)||!locations.compatible(a.building,b.building)) return 0;
  const x=a.subject, y=b.subject;
  const specific=!!a.observation && a.observation===b.observation;
  const sameRoom=!!room && room===br;
  const portalNetwork=[x,y].includes('network') && [x,y].includes('portal');
  if(x && y && x!==y && !portalNetwork && !specific) return 0;
  const dot=similarity(a.vector,b.vector);
  const located=(room && room===br)||(site && site===bs);
  const threshold=located && room && site && room===br && site===bs ? .858 : located ? .888 : .936;
  if(portalNetwork) return sameRoom && hours<=2 ? 1+dot : 0;
  if((physicalSubjects.has(x) || physicalSubjects.has(y)) && !located && (!!room!==!!br || !!site!==!!bs)){
    return dot>=threshold && hours<=2 ? 1+dot : 0;
  }
  if(x==='network' && y==='network' && !sameRoom && (!site || !bs || room || br)){
    return dot>=threshold && hours<=2 ? 1+dot : 0;
  }
  if(a.route && b.route && a.route!==b.route && !(a.observation && a.observation===b.observation)) return sameRoom && dot>=threshold && hours<=4 ? 1+dot : 0;
  if(x==='network' && y==='network' && sameRoom && hours<=4 && dot>=.78) return 2+dot;
  if(a.observation && b.observation && a.observation!==b.observation)return dot>=threshold?1+dot:0;
  const contextual=semanticSupport(a,b,hours,sameRoom,!!site && site===bs,dot);
  if(contextual)return contextual;
  if(!a.route || !b.route) return dot>=threshold && hours<=4 ? 1+dot : 0;
  if(dot>=threshold && hours<=8) {
    const meaning=a.meaning && b.meaning ? similarity(a.meaning,b.meaning) : dot;
    if(meaning<.41 && (!a.observation || a.observation!==b.observation))return 1+dot;
    return 2+(dot+meaning)/2;
  }
  return dot>=threshold-.032 && hours<=6 ? 1+dot : 0;
}
const symptomWindowMs=20*60*1000;
const networkReport=r=>r.subject==='network'||r.subject==='web-access';
function fitsGroupLocation(item,members) {
  const room=roomKey(item.room);
  return members.every(m=>(!room || !m.room || room===roomKey(m.room)) &&
    locations.compatible(item.building,m.building));
}
function recentNetworkContext(item,members,anchors) {
  if(!item.room || !networkReport(item))return false;
  if(item.route && item.route!=='D12')return false;
  const room=roomKey(item.room), time=Date.parse(item.time);
  const nearby=m=>(!m.route || m.route==='D12') && room===roomKey(m.room) &&
    Math.abs(time-Date.parse(m.time))<=symptomWindowMs;
  // Without an explicit outage, collect only co-located symptoms within one window.
  if(!anchors.length)return members.every(nearby);
  return item.subject==='web-access' && anchors.some(nearby);
}
function allowsGroup(item,members,faculty='') {
  if(item.faculty && faculty && item.faculty!==faculty)return false;
  if(locations.options(item.building).length || !fitsGroupLocation(item,members))return false;
  return members.every(m=>(!item.faculty || !m.faculty || item.faculty===m.faculty) &&
    !locations.options(m.building).length && !contradictory(item,m));
}
function match(item,groups) {
  let chosen=null, score=0, runner=0;
  const contextual=[];
  if(locations.options(item.building).length)return {chosen:null,score:0};
  for(const g of groups) {
    if(!g.members.length)continue;
    if(!allowsGroup(item,g.members,g.faculty))continue;
    let evidence=g.members;
    if(g.members.every(networkReport)){
      const anchors=g.members.filter(m=>m.subject==='network');
      if(recentNetworkContext(item,g.members,anchors))contextual.push(g);
      if(item.subject==='web-access')continue;
      if(anchors.length)evidence=anchors;
    }
    const ranked=evidence.map(member=>({member,score:pair(item,member)})).sort((a,b)=>b.score-a.score);
    let support=ranked[0].score;
    if(evidence.length>1){
      // Require corroboration without allowing a single weak paraphrase to
      // veto the entire incident. Conflicting known facts veto it above.
      const nearest=ranked[0].member;
      const sharedDetail=(item.observation && item.observation===nearest.observation) ||
        (item.room && roomKey(item.room)===roomKey(nearest.room) && item.subject && item.subject===nearest.subject) ||
        factKeys.some(key=>overlaps(item.facts[key],nearest.facts[key]));
      if(support>=2 && ranked[1].score<1 && !sharedDetail && support<2.86)support-=1;
      if(support>=2 && !sharedDetail && evidence.some(m=>m.subject && item.subject && m.subject!==item.subject))support-=1;
    }
    if(support>score){runner=score;chosen=g;score=support;}
    else runner=Math.max(runner,support);
  }
  if(contextual.length===1 && (score<2 || chosen===contextual[0]))return {chosen:contextual[0],score:2};
  if(contextual.length)return {chosen:contextual[0],score:1};
  if(score>=2 && runner>=2 && score-runner<.025) score-=1;
  return {chosen,score};
}
module.exports={embed,embedMeanings,meaningText,meaningVersion,mask,maskPrivate,prepare,match,allowsGroup,parseCSV,classify,normalize,subject,loadWebExamples,inferWebSymptom,incidentFacts,similarity};
