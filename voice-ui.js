'use strict';
function voiceDialog(){
  const dial=config.line?.number;
  const hotline=dial?'<a class="btn" href="tel:'+esc(dial)+'">Позвонить на горячую линию · '+esc(dial)+'</a>':'';
  panel('Голосовое обращение','<div class="dialogbody">'+hotline+'<p>Назовите место и опишите проблему. Одна запись — до минуты.</p><label class="field" id="micField" hidden>Микрофон<select id="micInput"></select></label><div class="voiceStatus" role="status">Можно начинать запись</div><meter id="voiceLevel" aria-label="Уровень звука" min="0" max="1" value="0" hidden></meter><div class="actions"><button type="button" class="btn primary" id="talk">Начать запись</button><button type="button" class="btn primary" id="sendVoice" hidden>Завершить и отправить</button><button type="button" class="btn" id="chooseAudio">Выбрать аудиофайл</button></div><input id="audioFile" type="file" accept="audio/*,.wav,.m4a,.mp3,.ogg,.webm" hidden><div id="voiceResult"></div></div>');
  const el=id=>modal.querySelector('#'+id);
  const talk=el('talk'), finish=el('sendVoice'), choose=el('chooseAudio'), file=el('audioFile');
  const level=el('voiceLevel'), select=el('micInput'), field=el('micField'), result=el('voiceResult');
  const status=modal.querySelector('.voiceStatus');
  let stream,context,node,timer,closed=false,requestId,payload,mode='idle';
  async function devices(){
    if(!navigator.mediaDevices?.enumerateDevices)return;
    try{
      const inputs=(await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='audioinput' && d.deviceId && d.deviceId!=='default' && d.deviceId!=='communications');
      if(closed)return;
      const previous=select.value;
      select.replaceChildren(new Option('Системный микрофон',''),...inputs.map((d,i)=>new Option(d.label||'Микрофон '+(i+1),d.deviceId)));
      if(inputs.some(d=>d.deviceId===previous))select.value=previous;
      field.hidden=inputs.length<2;
    }catch{}
  }
  devices();
  function controls(state){
    mode=state;
    talk.hidden=!['idle','retry'].includes(state);talk.disabled=false;
    talk.textContent=state==='retry'?'Повторить отправку':'Начать запись';
    finish.hidden=state!=='recording';finish.disabled=false;
    choose.hidden=!['idle','retry'].includes(state);
    select.disabled=!['idle','retry'].includes(state);
    level.hidden=state!=='recording';
  }
  function release(){
    clearTimeout(timer);
    if(node){node.port.onmessage=null;node.disconnect();node=null;}
    stream?.getTracks().forEach(t=>{t.onended=null;t.stop();});stream=null;
    if(context && context.state!=='closed')context.close().catch(()=>{});
    context=null;
  }
  function dispose(){
    if(modal.open && modal.contains(talk))return;
    closed=true;release();modal.removeEventListener('close',dispose);
  }
  modal.addEventListener('close',dispose);
  function failure(error,retry=false){
    release();if(closed)return;
    const tips={NotAllowedError:'Браузер заблокировал микрофон. Разрешите доступ в настройках сайта или выберите аудиофайл.',
      NotFoundError:'Микрофон не найден. Подключите устройство или выберите аудиофайл.',
      NotReadableError:'Микрофон занят или недоступен. Выберите другое устройство или аудиофайл.'};
    status.textContent=tips[error.name]||error.message;
    if(!retry)payload=null;
    controls(retry?'retry':'idle');
  }
  async function submit(){
    if(closed)return;
    controls('sending');status.textContent='Распознаём речь и ищем связанные обращения…';
    try{
      const response=await fetch('/api/voice',{method:'POST',headers:{'Content-Type':'audio/wav','X-Request-Id':requestId,Authorization:'Bearer '+key},body:payload});
      const reply=await response.json();
      if(!response.ok){failure(Error(reply.error||'Не удалось принять запись.'),response.status>=500 || /занята/.test(reply.error||''));return;}
      if(closed)return;
      status.textContent='Принято · '+ticketNo({id:reply.ticket});
      result.innerHTML='<details><summary>Посмотреть расшифровку</summary><p class="source">'+esc(reply.text)+'</p></details>';
      if(reply.buildings?.length){
        const prompt=document.createElement('p');prompt.textContent='На какой улице находится этот корпус?';result.append(prompt);
        const choices=document.createElement('div');choices.className='actions';result.append(choices);
        for(const building of reply.buildings){
          const button=document.createElement('button');button.type='button';button.className='btn';button.textContent=building;choices.append(button);
          button.onclick=async()=>{
            for(const b of choices.children)b.disabled=true;
            try{
              const response=await fetch('/api/voice-location',{method:'POST',headers:{'Content-Type':'application/json','X-Request-Id':requestId,Authorization:'Bearer '+key},body:JSON.stringify({building})});
              if(!response.ok)throw Error((await response.json()).error);
              prompt.textContent=building;choices.remove();
            }catch(error){prompt.textContent=error.message;for(const b of choices.children)b.disabled=false;}
          };
        }
      }
      payload=null;controls('done');
    }catch(error){failure(error,true);}
  }
  function stop(){
    if(mode!=='recording')return;
    controls('stopping');
    status.textContent='Готовим запись…';
    node.port.postMessage('stop');
  }
  finish.onclick=stop;
  talk.onclick=async()=>{
    if(mode==='retry'){await submit();return;}
    controls('opening');status.textContent='Ожидаем доступ к микрофону…';
    try{
      if(!navigator.mediaDevices?.getUserMedia || !window.AudioContext)throw Error('Этот браузер не предоставляет доступ к микрофону. Выберите аудиофайл или откройте UniPulse в Chrome или Edge.');
      requestId=crypto.randomUUID();
      context=new AudioContext();
      const resume=context.resume();
      resume.catch(()=>{});
      const selected=select.value;
      const opened=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,...(selected && {deviceId:{exact:selected}})}});
      if(closed){opened.getTracks().forEach(t=>t.stop());return;}
      stream=opened;await resume;
      if(closed)return;
      await context.audioWorklet.addModule('/mic-capture.js');
      if(closed)return;
      const rate=context.sampleRate, chunks=[];
      let length=0, heard=false;
      const input=context.createMediaStreamSource(stream);
      node=new AudioWorkletNode(context,'unipulse-recorder',{channelCount:1,channelCountMode:'explicit'});
      input.connect(node);node.connect(context.destination);
      node.onprocessorerror=()=>failure(Error('Запись прервалась. Попробуйте ещё раз или выберите аудиофайл.'));
      node.port.onmessage=async({data})=>{
        if(closed)return;
        if(data==='end'){
          release();
          try{
            if(!heard || !length)throw Error('Звук не слышен. Проверьте индикатор, выберите микрофон и повторите запись.');
            const samples=new Float32Array(length);
            let offset=0;for(const chunk of chunks){samples.set(chunk,offset);offset+=chunk.length;}
            payload=await speechWave(samples,rate);await submit();
          }catch(error){failure(error);}
          return;
        }
        const remaining=Math.max(0,Math.floor(rate*60)-length);
        const chunk=data.subarray(0,remaining);
        chunks.push(chunk);length+=chunk.length;
        let energy=0;for(const sample of chunk)energy+=sample*sample;
        const rms=Math.sqrt(energy/(chunk.length||1));
        level.value=Math.min(1,rms*8);
        if(rms>.003)heard=true;
        if(length>=rate*60)stop();
      };
      stream.getAudioTracks()[0].onended=stop;
      controls('recording');status.textContent='Идёт запись. Говорите в микрофон.';
      timer=setTimeout(stop,60000);
      devices();
    }catch(error){failure(error);}
  };
  choose.onclick=()=>file.click();
  file.onchange=async()=>{
    const audio=file.files[0];file.value='';if(!audio)return;
    controls('opening');status.textContent='Читаем аудиофайл…';
    try{
      if(audio.size>16*1024*1024)throw Error('Выберите запись до 16 МБ и не длиннее минуты.');
      const decoded=await new OfflineAudioContext(1,1,16000).decodeAudioData(await audio.arrayBuffer());
      if(decoded.duration>60.1)throw Error('Выберите запись длительностью до минуты.');
      const mono=new Float32Array(decoded.length);
      for(let ch=0;ch<decoded.numberOfChannels;ch++){
        const samples=decoded.getChannelData(ch);
        for(let i=0;i<mono.length;i++)mono[i]+=samples[i]/decoded.numberOfChannels;
      }
      requestId=crypto.randomUUID();payload=await speechWave(mono,decoded.sampleRate);await submit();
    }catch(error){failure(error.name==='EncodingError'?Error('Не удалось прочитать файл. Выберите WAV или MP3.'):error);}
  };
  controls('idle');
}
async function speechWave(samples,rate){
  if(rate===16000)return toWave(samples);
  const offline=new OfflineAudioContext(1,Math.ceil(samples.length*16000/rate),16000);
  const buffer=offline.createBuffer(1,samples.length,rate);buffer.copyToChannel(samples,0);
  const source=offline.createBufferSource();source.buffer=buffer;source.connect(offline.destination);source.start();
  return toWave((await offline.startRendering()).getChannelData(0));
}


function toWave(samples){
  const bytes=new ArrayBuffer(44+2*samples.length),view=new DataView(bytes);
  const label=(offset,s)=>[...s].forEach((c,i)=>view.setUint8(offset+i,c.charCodeAt(0)));
  label(0,'RIFF');view.setUint32(4,bytes.byteLength-8,true);label(8,'WAVE');label(12,'fmt ');
  view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
  view.setUint32(24,16000,true);view.setUint32(28,32000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);
  label(36,'data');view.setUint32(40,samples.length*2,true);
  samples.forEach((v,i)=>view.setInt16(44+2*i,Math.round(Math.max(-1,Math.min(1,v))*32767),true));
  return bytes;
}
