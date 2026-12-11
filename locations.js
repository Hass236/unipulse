'use strict';
// Use only the building/address combinations documented by ChGU. Numbers
// repeat at the Yashin campus; the reporter's faculty is not location evidence.
(function(root) {
  const streets=[
    ['Шерипова',/шерипов[а-я]*/iu], ['Дудаева',/дудаев[а-я]*/iu],
    ['Льва Яшина',/яшин[а-я]*/iu], ['Субры Кишиевой',/кишиев[а-я]*|киевск[а-я]*/iu],
    ['Мохаммеда Али',/м[оу]хамм?[еа]да\s+али|киров[а-я]*/iu]
  ];
  const ordinals=['перв','втор','трет','четверт','пят'];
  function numberOf(text) {
    const digits=text.match(/корпус[аеу]?\s*№?\s*(\d{1,2})(?![\d–-])|(?<![\d–-])(\d{1,2})(?:-?(?:й|м|ом|го))?\s+корпус/iu);
    if(digits)return +(digits[1]||digits[2]);
    const index=ordinals.findIndex(word=>new RegExp(word+'[а-яёь]*\\s+корпус','iu').test(text));
    return index<0?null:index+1;
  }
  function streetOf(text) {
    // A surname mentioned elsewhere in a message does not establish an address.
    return streets.find(([,pattern])=>pattern.test(text))?.[0] || '';
  }
  function extract(text) {
    const input=String(text||'').replace(/ё/gi,'е');
    const address=input.match(/(?:\b(?:ул|пр)\.|\(?ул(?:ица|ице|\.)?|на|бульвар[е]?|проспект[е]?|б-р|кампус[е]?\s+на)\s+(?:(?:а\.|асланбека|льва|субры)\s*)?(?:шерипова|дудаева|яшина|кишиевой|киевской|киевская|кирова|м[оу]хамм?[еа]да\s+али)(?:,\s*\d{1,3}[а-я]?|\s+\d{1,3}[а-я]?(?![\d-]))?/iu);
    const number=numberOf(input);
    const campus=/кампус[а-я]*/iu.test(input);
    if(number && (address || campus))return 'Корпус №'+number+(campus?' кампуса':'')+(address?' · '+address[0].trim():'');
    if(address)return address[0].trim();
    return number?'Корпус №'+number:'';
  }
  function options(building,text='') {
    const supplied=String(building||'');
    const value=supplied || extract(text);
    const n=numberOf(value);
    if(!n || n>5 || streetOf(value) || /кампус/iu.test(value) || streetOf(extract(text)))return [];
    const main=n<=2?'ул. А. Шерипова, 32':n===3?'б-р Дудаева, 17':'пр. Мохаммеда Али, 47';
    const campus=n<=2?'ул. Льва Яшина, 21':'ул. Льва Яшина, 31а';
    return [(n>=4?'Учебный корпус':'Корпус №'+n)+' · '+main,'Кампус · корпус №'+n+' · '+campus];
  }
  function houseOf(value){
    const street=streets.find(([,pattern])=>pattern.test(value));
    if(!street)return '';
    const match=value.match(street[1]);
    return value.slice(match.index+match[0].length).match(/^\s*,?\s*(?:(?:д\.|дом)\s*)?(\d{1,3}[а-я]?)(?![\dа-я])/iu)?.[1]?.toLowerCase() || '';
  }
  function key(value){
    const text=String(value||'').toLowerCase().replace(/ё/g,'е');
    const street=streetOf(text),n=numberOf(text);
    if(street){
      const last=houseOf(text);
      const facility=text.match(/общежити|столов|пищеблок|библиотек/u)?.[0]||'';
      return [street,last,n?'корпус '+n:'',facility].filter(Boolean).join(' ');
    }
    return n?(text.includes('кампус')?'кампус ':'')+'корпус '+n:text.replace(/[.,№\s]+/g,' ').trim();
  }
  function compatible(x,y){
    if(!x || !y || key(x)===key(y))return true;
    const street=streetOf(x);
    if(!street || street!==streetOf(y))return false;
    const parts=s=>[numberOf(s),houseOf(s),
      s.toLowerCase().match(/общежити|столов|пищеблок|библиотек|учебный корпус/u)?.[0]];
    const a=parts(x), b=parts(y);
    return a.every((v,i)=>!v || !b[i] || v===b[i]);
  }
  function isDeaneryBuilding(building,description=''){
    const place=String(building||'').toLowerCase().replace(/ё/g,'е');
    if(streetOf(place)!=='Дудаева' || houseOf(place)!=='17' || /17\s*[/–-]\s*[\dа-яa-z]/iu.test(place))return false;
    const facility=/столов|пищеблок|общежити|библиотек/u;
    if(facility.test(place))return false;
    // A street address alone is shared with the canteen. Require evidence of the teaching building.
    const context=/корпус/u.test(place)?place:String(description||'').toLowerCase();
    const number=numberOf(context);
    if(facility.test(context))return false;
    return number===3 || (number===null && /учебн[а-я]*\s+корпус/u.test(context));
  }
  const api={extract,numberOf,options,key,streetOf,compatible,isDeaneryBuilding};
  if(typeof module!=='undefined' && module.exports)module.exports=api;
  else root.UniPulseLocations=api;
})(globalThis);
