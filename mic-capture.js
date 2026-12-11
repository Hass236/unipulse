'use strict';
class UniPulseRecorder extends AudioWorkletProcessor {
  constructor(){
    super();
    this.buffer=new Float32Array(4096);
    this.used=0;
    this.done=false;
    this.port.onmessage=()=>{
      if(this.used)this.flush();
      this.done=true;
      this.port.postMessage('end');
    };
  }
  flush(){
    const chunk=this.buffer.slice(0,this.used);
    this.port.postMessage(chunk,[chunk.buffer]);
    this.used=0;
  }
  process(inputs){
    if(this.done)return false;
    const mono=inputs[0]?.[0];
    if(!mono)return true;
    for(let i=0;i<mono.length;i++){
      this.buffer[this.used++]=mono[i];
      if(this.used===this.buffer.length)this.flush();
    }
    return true;
  }
}
registerProcessor('unipulse-recorder',UniPulseRecorder);
