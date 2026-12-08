const zlib = require('node:zlib');

function lzw(input) {
  let bit = 0, bits = 9, next = 258, previous = null;
  let dict = Array.from({length:256},(_,i)=>Buffer.from([i]));
  const chunks=[];
  function read() { let n=0; for(let i=0;i<bits;i++){const byte=input[bit>>3]; if(byte===undefined) throw Error('truncated LZW'); n=(n<<1)|((byte>>(7-(bit&7)))&1);bit++;} return n; }
  for (;;) {
    const code=read();
    if(code===257) break;
    if(code===256){dict=Array.from({length:256},(_,i)=>Buffer.from([i]));bits=9;next=258;previous=null;continue;}
    const value=dict[code] || (code===next && previous ? Buffer.concat([previous,previous.subarray(0,1)]) : null);
    if(!value) throw Error('invalid LZW TIFF');
    chunks.push(value);
    if(previous){dict[next++]=Buffer.concat([previous,value.subarray(0,1)]);if(next===(1<<bits)-1 && bits<12)bits++;}
    previous=value;
  }
  return Buffer.concat(chunks);
}
function decodeTiff(bytes) {
  const b=Buffer.from(bytes); if(b.length<8 || !['II','MM'].includes(b.toString('ascii',0,2))) throw Error('invalid TIFF');
  const le=b.toString('ascii',0,2)==='II';
  const u16=p=>le?b.readUInt16LE(p):b.readUInt16BE(p), u32=p=>le?b.readUInt32LE(p):b.readUInt32BE(p);
  if(u16(2)!==42) throw Error('unsupported TIFF');
  const entries=new Map(), ifd=u32(4), count=u16(ifd);
  if(count>100 || ifd+2+count*12>b.length) throw Error('invalid TIFF directory');
  for(let i=0;i<count;i++){const p=ifd+2+i*12;entries.set(u16(p),{type:u16(p+2),count:u32(p+4),value:u32(p+8),p:p+8});}
  function values(tag, fallback) {const e=entries.get(tag);if(!e)return fallback;const size=e.type===3?2:4;if(e.count>10000)throw Error('invalid TIFF array');const p=e.count*size<=4?e.p:e.value;const out=[];for(let i=0;i<e.count;i++){const at=p+i*size;if(at+size>b.length)throw Error('truncated TIFF');out.push(e.type===3?u16(at):u32(at));}return out;}
  const width=values(256)[0],height=values(257)[0],sampleBits=values(258,[32])[0],compression=values(259,[1])[0],strips=values(273),counts=values(279),samples=values(277,[1])[0],format=values(339,[3])[0],predictor=values(317,[1])[0];
  if(!width||!height||width>256||height>256||sampleBits!==32||samples!==1||format!==3||!strips||!counts||strips.length!==counts.length)throw Error('unsupported elevation TIFF');
  const chunks=strips.map((offset,i)=>{const end=offset+counts[i];if(end>b.length)throw Error('truncated TIFF raster');const raw=b.subarray(offset,end);return compression===1?raw:compression===5?lzw(raw):compression===8||compression===32946?zlib.inflateSync(raw):(()=>{throw Error('unsupported TIFF compression')})();});
  const raw=Buffer.concat(chunks);if(raw.length<width*height*4)throw Error('truncated elevation raster');
  const heights=new Float32Array(width*height);
  for(let i=0;i<heights.length;i++){const p=i*4;heights[i]=le?raw.readFloatLE(p):raw.readFloatBE(p);}
  if(predictor===2){for(let y=0;y<height;y++)for(let x=1;x<width;x++)heights[y*width+x]+=heights[y*width+x-1];}
  else if(predictor!==1)throw Error('unsupported TIFF predictor');
  return {width,height,heights};
}
module.exports={decodeTiff};
