const path=require('node:path');
const crypto=require('node:crypto');
const {pipeline}=require('@huggingface/transformers');
const {mask}=require('./engine.cjs');
const {ingest,db,transaction}=require('./store.cjs');
const locations=require('./locations');

function readWave(bytes){
  if(bytes.length<44||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE')throw Error('Нужна запись WAV PCM.');
  let rate=0,channels=0;
  for(let pos=12;pos+8<=bytes.length;){
    const tag=bytes.toString('ascii',pos,pos+4),size=bytes.readUInt32LE(pos+4),start=pos+8;
    if(start+size>bytes.length)break;
    if(tag==='fmt '&&size>=16){
      channels=bytes.readUInt16LE(start+2);rate=bytes.readUInt32LE(start+4);
      if(bytes.readUInt16LE(start)!==1||bytes.readUInt16LE(start+14)!==16||channels!==1||rate<8000||rate>48000)throw Error('Нужна монофоническая запись PCM16.');
    }
    if(tag==='data'&&rate&&size>=2){
      const samples=new Int16Array(size>>1);
      for(let i=0;i<samples.length;i++)samples[i]=bytes.readInt16LE(start+i*2);
      return {rate,samples};
    }
    pos=start+size+(size%2);
  }
  throw Error('В записи отсутствует звуковая дорожка.');
}
let model,pending=0,queue=Promise.resolve();
async function recognize(samples,rate){
  if(samples.length/rate>65||samples.length/rate<.3)throw Error('Длительность сообщения должна быть от секунды до минуты.');
  let loud=0;
  for(const sample of samples)if(Math.abs(sample)>200)loud++;
  if(loud<rate*.08)throw Error('Речь не слышна. Повторите запись.');
  const input=new Float32Array(Math.round(samples.length*16000/rate));
  for(let i=0;i<input.length;i++){
    const pos=i*rate/16000,j=Math.floor(pos),fraction=pos-j;
    input[i]=((1-fraction)*samples[j]+fraction*samples[Math.min(j+1,samples.length-1)])/32768;
  }
  model??=pipeline('automatic-speech-recognition',path.join(__dirname,'private','model-cache','Xenova','whisper-base'),{dtype:'q8',local_files_only:true}).catch(e=>{model=null;throw e;});
  const result=await (await model)(input,{language:'russian',task:'transcribe',chunk_length_s:25,stride_length_s:4,do_sample:false});
  const text=mask(result.text.trim());
  if(!/[а-яёa-z]{2}/iu.test(text))throw Error('Не удалось разобрать речь. Повторите запись.');
  return text;
}
function transcribe(samples,rate){
  if(pending>=5)return Promise.reject(Error('Линия занята. Повторите через минуту.'));
  pending++;
  const job=queue.then(()=>recognize(samples,rate)).finally(()=>pending--);
  queue=job.catch(()=>{});
  return job;
}
function voiceId(id,channel,user){
  return 'VOICE-'+crypto.createHash('sha256').update(channel+'|'+user.email+'|'+id).digest('hex').slice(0,28);
}
function receipt(id){
  const row=db.prepare('SELECT a.ticket,a.text,a.building,t.status FROM appeals a JOIN tickets t ON a.ticket=t.id WHERE a.id=?').get(id);
  return row?{ticket:row.ticket,text:row.text,buildings:row.status==='closed'?[]:locations.options(row.building)}:null;
}
function clarifyVoiceLocation(id,user,building){
  const appeal=voiceId(id,'microphone',user);
  return transaction(()=>{
    const saved=receipt(appeal);
    if(!saved?.buildings.includes(building))throw Error('Для этой записи вариант корпуса недоступен.');
    db.prepare('UPDATE appeals SET building=? WHERE id=?').run(building,appeal);
    db.prepare("UPDATE clarifications SET answer=? WHERE appeal=? AND answer=''").run(building,appeal);
    return receipt(appeal);
  });
}
async function submitTranscript({id,channel,user,text,room}){
  const appeal=voiceId(id,channel,user);
  await ingest([{appeal_id:appeal,text,room,channel,created_at:new Date().toISOString(),manual:true}],user);
  return receipt(appeal);
}
const voiceJobs=new Map();
async function voiceAppeal({id,channel,user,samples,rate}){
  const appeal=voiceId(id,channel,user);
  const saved=receipt(appeal);
  if(saved)return saved;
  if(voiceJobs.has(appeal))return voiceJobs.get(appeal);
  const job=transcribe(samples,rate).then(text=>submitTranscript({id,channel,user,text})).finally(()=>voiceJobs.delete(appeal));
  voiceJobs.set(appeal,job);
  return job;
}
module.exports={readWave,transcribe,submitTranscript,voiceAppeal,clarifyVoiceLocation};
