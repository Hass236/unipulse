const dgram=require('node:dgram');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const sip=require('sip');
const {prepare}=require('./engine.cjs');
const locations=require('./locations');
const {alaw,mulaw}=require('alawmulaw');
const {readWave,transcribe,submitTranscript}=require('./voice.cjs');

// Direct UDP trunk for a trusted PBX or a local SIP handset. Media is G.711 mono, 8 kHz.
function startLine(httpPort,getPublicNumber=()=>''){
  const host=process.env.UNIPULSE_SIP_HOST||'127.0.0.1';
  const peer=process.env.UNIPULSE_SIP_PEER||'127.0.0.1';
  const extension=process.env.UNIPULSE_EXTENSION||'7050';
  const socket=dgram.createSocket('udp4');
  const line={ready:false,extension,uri:''};
  const calls=new Map(),recent=new Map();
  const prompts=Object.fromEntries(['greeting','saved','retry','location'].map(name=>{
    const audio=readWave(fs.readFileSync(path.join(__dirname,'assets','voice',name+'.wav'))).samples;
    const tail=name==='greeting'?Int16Array.from({length:1600},(_,i)=>i<500?0:Math.round(6000*Math.sin(i*.68))):[];
    const samples=Int16Array.from([...audio,...tail]);
    return [name,[mulaw.encode(samples),alaw.encode(samples)]];
  }));
  function send(message,remote){
    socket.send(Buffer.from(sip.stringify(message)),remote.port,remote.address);
  }
  function forget(call){
    clearInterval(call.clock);clearTimeout(call.expiry);clearTimeout(call.hardStop);
    if(!calls.delete(call.id))return;
    call.closed=true;
    recent.set(call.id,Date.now()+32000);
    try{call.media.close();}catch{}
  }
  function play(call,name,done){
    clearInterval(call.clock);
    const audio=prompts[name][call.format===0?0:1];
    let offset=0;
    call.clock=setInterval(()=>{
      if(offset>=audio.length){clearInterval(call.clock);done?.();return;}
      const frame=Buffer.alloc(172,call.format===0?255:213);
      frame[0]=128;frame[1]=call.format;frame.writeUInt16BE(call.seq++&65535,2);
      frame.writeUInt32BE(call.stamp>>>0,4);frame.writeUInt32BE(call.ssrc,8);
      frame.set(audio.subarray(offset,offset+160),12);offset+=160;call.stamp+=160;
      call.media.send(frame,call.port,peer);
    },20);
  }
  function end(call){
    if(!call.closed&&call.acked){
      const h=call.request.headers;
      send({method:'BYE',uri:h.contact?.[0]?.uri||h.from.uri,headers:{to:h.from,from:call.answer.headers.to,'call-id':call.id,cseq:{seq:1,method:'BYE'},via:[{protocol:'UDP',host,port:socket.address().port,params:{branch:'z9hG4bK'+crypto.randomUUID()}}],'max-forwards':70}},call.remote);
    }
    forget(call);
  }
  async function finish(call,hangup=false){
    if(hangup)forget(call);
    if(call.processing)return;
    call.processing=true;clearInterval(call.clock);clearTimeout(call.expiry);clearTimeout(call.hardStop);
    let response='retry';
    try{
      const data=new Uint8Array(call.length).fill(call.format===0?255:213);
      for(const [offset,bytes] of call.frames)data.set(bytes,offset);
      const samples=(call.format===0?mulaw:alaw).decode(data);
      let words='';
      try{words=await transcribe(samples,8000);}catch(e){if(!call.firstText)throw e;}
      let room='';
      if(!call.firstText){
        const info=prepare({text:words,created_at:new Date().toISOString()});
        if(!call.closed && (locations.options(info.building).length || (!info.room && !info.building && ['network','portal','projector','heating','light','socket','window','door'].includes(info.subject)))){
          call.firstText=words;call.frames.clear();call.first=undefined;call.length=0;call.processing=false;
          call.playingGreeting=true;
          play(call,'location',()=>{call.playingGreeting=false;});
          call.expiry=setTimeout(()=>finish(call),25000);
          call.hardStop=setTimeout(()=>finish(call),65000);
          return;
        }
      }else if(/^\d{1,3}(?:[-–]\d{1,3})?[.!?]?$/.test(words.trim())){
        room=words.trim().replace(/[.!?]$/,'');
      }
      const text=call.firstText?call.firstText+(words?'\nУточнение места: '+words:''):words;
      await submitTranscript({id:call.id,channel:'phone',user:{email:'voice-line',faculty:''},text,room});
      response='saved';
    }catch{ /* Status is spoken to the caller. */ }
    call.frames.clear();
    if(!call.closed)play(call,response,()=>end(call));
  }
  function receive(call,packet,remote){
    if(call.processing||remote.address!==peer||packet.length<13||packet[0]>>6!==2||(packet[1]&127)!==call.format)return;
    let start=12+(packet[0]&15)*4;
    if(packet[0]&16){
      if(start+4>packet.length)return;
      start+=4+packet.readUInt16BE(start+2)*4;
    }
    const last=packet.length-(packet[0]&32?packet.at(-1):0);
    if(start>=last||last-start>1600)return;
    const bytes=packet.subarray(start,last),timestamp=packet.readUInt32BE(4);
    if(call.first===undefined)call.first=timestamp;
    const offset=(timestamp-call.first)>>>0;
    if(offset+bytes.length>8000*60||call.frames.size>=7000)return;
    call.frames.set(offset,bytes);call.length=Math.max(call.length,offset+bytes.length);
    const decoder=call.format===0?mulaw:alaw;
    let loud=0;
    for(const b of bytes)if(Math.abs(decoder.decodeSample(b))>380)loud++;
    if(loud>bytes.length*.08){
      clearTimeout(call.expiry);
      call.expiry=setTimeout(()=>finish(call),2500);
      if(call.playingGreeting){clearInterval(call.clock);call.playingGreeting=false;}
    }
  }
  socket.on('message',(bytes,remote)=>{
    if(remote.address!==peer||bytes.length>16384)return;
    try{
      const req=sip.parse(bytes.toString('utf8'));if(!req?.method)return;
      const id=req.headers['call-id'];
      if(!id||id.length>255)return;
      const reply=(status,reason)=>send(sip.makeResponse(req,status,reason),remote);
      const call=calls.get(id);
      if(req.method==='OPTIONS')return reply(200,'OK');
      if(req.method==='BYE'){reply(call||recent.has(id)?200:481,call||recent.has(id)?'OK':'Unknown dialog');if(call)finish(call,true);return;}
      if(req.method==='ACK'){
        if(call?.answer&&!call.acked){
          call.acked=true;call.playingGreeting=true;
          play(call,'greeting',()=>{call.playingGreeting=false;});
        }
        return;
      }
      if(req.method!=='INVITE')return reply(405,'Method not allowed');
      if(call){if(call.answer)send(call.answer,remote);return;}
      for(const [k,t] of recent)if(t<Date.now())recent.delete(k);
      if(recent.has(id))return reply(481,'Dialog ended');
      if(calls.size>=3)return reply(486,'Busy');
      const called=sip.parseUri(req.uri)?.user||'';
      const number=getPublicNumber();
      if(called!==extension && !(number && (called===number||called===number.slice(1))))return reply(404,'Unknown extension');
      const offer=/^m=audio (\d+) RTP\/AVP ([\d ]+)/m.exec(req.content||'');
      const remotePort=Number(offer?.[1]),fmt=offer?.[2].trim().split(/\s+/).map(Number).find(n=>n===0||n===8);
      if(!remotePort||remotePort>65535||fmt===undefined)return reply(488,'G.711 required');
      const media=dgram.createSocket('udp4');
      const c={id,request:req,remote,media,port:remotePort,format:fmt,frames:new Map(),length:0,stamp:0,seq:0,ssrc:crypto.randomBytes(4).readUInt32BE()};
      calls.set(id,c);
      media.on('error',()=>forget(c));media.on('message',(p,r)=>receive(c,p,r));
      media.bind(0,host,()=>{
        if(c.closed)return;
        const sdp=['v=0','o=unipulse 1 1 IN IP4 '+host,'s=UniPulse','c=IN IP4 '+host,'t=0 0','m=audio '+media.address().port+' RTP/AVP '+fmt,'a=rtpmap:'+fmt+' '+(fmt===0?'PCMU':'PCMA')+'/8000','a=sendrecv',''].join('\r\n');
        c.answer=sip.makeResponse(req,200,'OK',{headers:{to:{...req.headers.to,params:{...req.headers.to.params,tag:crypto.randomUUID()}},contact:[{uri:line.uri}],'content-type':'application/sdp'},content:sdp});
        send(c.answer,remote);
        c.expiry=setTimeout(()=>finish(c),65000);
        c.hardStop=setTimeout(()=>finish(c),67000);c.hardStop.unref();
      });
    }catch{/* Ignore malformed datagrams. */}
  });
  socket.on('error',err=>{line.ready=false;console.error('SIP line:',err.code||'unavailable');});
  socket.bind(Number(process.env.UNIPULSE_SIP_PORT??(httpPort===4183?5068:0)),host,()=>{
    line.uri='sip:'+extension+'@'+host+':'+socket.address().port;line.ready=true;
    console.log('UniPulse SIP '+line.uri);
  });
  return line;
}
module.exports={startLine};
