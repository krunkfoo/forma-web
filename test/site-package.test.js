const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createService, decodeTiff } = require('../lib/sitePackage');
const fixture = require('./fixtures/parcel.json');

function tinyTiff() {
  const b = Buffer.alloc(8 + 2 + 9 * 12 + 4 + 16);
  b.write('II', 0); b.writeUInt16LE(42, 2); b.writeUInt32LE(8, 4);
  b.writeUInt16LE(9, 8);
  const entries = [[256,4,2],[257,4,2],[258,3,32],[259,3,1],[273,4,122],[277,3,1],[278,4,2],[279,4,16],[339,3,3]];
  entries.forEach(([tag,type,value],i)=>{const p=10+i*12;b.writeUInt16LE(tag,p);b.writeUInt16LE(type,p+2);b.writeUInt32LE(1,p+4);b.writeUInt32LE(value,p+8)});
  [10,11,12,13].forEach((v,i)=>b.writeFloatLE(v,122+i*4));
  return b;
}

test('terrain TIFF decoder reads little endian Float32 heights', () => {
  assert.deepEqual([...decodeTiff(tinyTiff()).heights], [10,11,12,13]);
});

test('site package uses parcel frame, source labels and cache by parcel id', async () => {
  const calls=[];
  const fetchImpl=async url=>{calls.push(String(url)); const u=String(url); const t=u.includes('3DEPElevation'); const image=u.includes('exportImage'); return {ok:true,headers:{get:()=>t?'image/tiff':image?'image/png':'application/json'},json:async()=>u.includes('CRAPublic')?fixture.sonomaLot:u.includes('identify')?{}:fixture.sonoma,arrayBuffer:async()=>t?tinyTiff():Buffer.from('png')};};
  const service=createService({fetchImpl, buildingsProvider:async()=>[{ring:[[-122.65,38.495],[-122.6499,38.495],[-122.6499,38.4949],[-122.65,38.495]],height:6.4,id:'b1'}]});
  const a=await service.get({lat:38.495,lon:-122.65});
  const b=await service.get({lat:38.495,lon:-122.65});
  assert.equal(a.parcel.apn,'028-340-030');
  assert.equal(a.terrain.width,2);
  assert.equal(a.terrain.height,2);
  assert.equal(a.terrain.resolution,'1m');
  assert.equal(a.buildings[0].heightMeters,6.4);
  assert.equal(a.buildings[0].heightEstimated,false);
  assert.equal(a.parcel.note,'County record, not a survey');
  assert.equal(a.note,'Context only, not a survey');
  assert.deepEqual(a,b);
  assert.equal(calls.filter(x=>x.includes('3DEPElevation')).length,1);
  assert.equal(service.getTerrain(a.terrain.url.split('/').pop()).length,16);
});

test('terrain falls back to 1/3 arc-second and says so', async () => {
  let attempts=0;
  const parcelService={get:async()=>({parcel:{apn:'1',ring:fixture.sonoma.features[0].geometry.rings[0],source:'Sonoma',sourceUrl:'county'}})};
  const service=createService({parcelService,fetchImpl:async url=>{if(String(url).includes('3DEPElevation')){attempts++;if(attempts===1)throw Error('1m unavailable');return {ok:true,headers:{get:()=> 'image/tiff'},arrayBuffer:async()=>tinyTiff()};}throw Error('optional image unavailable');},buildingsProvider:async()=>[]});
  const result=await service.get({lat:38.495,lon:-122.65});
  assert.equal(attempts,2);
  assert.equal(result.terrain.resolution,'1/3 arc-second');
  assert.equal(result.terrain.resolutionVerified,false);
});

test('site package route enforces key, flag and location validation', async () => {
  const {createRouter}=require('../routes/mtSitePackage');
  const previous={key:process.env.MAKETURN_APP_KEY,flag:process.env.PROPERTY_CONTEXT_ENABLED};
  process.env.MAKETURN_APP_KEY='site-test';process.env.PROPERTY_CONTEXT_ENABLED='1';
  const router=createRouter({get:async()=>({available:true}),getTerrain:()=>Buffer.alloc(4),getTexture:()=>null});
  function call(query,key){const handlers=router.stack.find(x=>x.route?.path==='/site-package').route.stack;return new Promise((resolve,reject)=>{const req={query,get:()=>key};const res={statusCode:200,status(n){this.statusCode=n;return this;},set(){return this;},json(body){resolve({status:this.statusCode,body});}};let i=0;const next=e=>{if(e)return reject(e);Promise.resolve(handlers[i++].handle(req,res,next)).catch(reject);};next();});}
  try{
    assert.equal((await call({lat:'38',lon:'-122'})).status,401);
    assert.equal((await call({lat:'bad',lon:'-122'},'site-test')).status,400);
    assert.equal((await call({apn:'028-340-030',county:'sonoma'},'site-test')).status,200);
    process.env.PROPERTY_CONTEXT_ENABLED='0';
    assert.equal((await call({lat:'38',lon:'-122'},'site-test')).status,503);
  }finally{if(previous.key===undefined)delete process.env.MAKETURN_APP_KEY;else process.env.MAKETURN_APP_KEY=previous.key;if(previous.flag===undefined)delete process.env.PROPERTY_CONTEXT_ENABLED;else process.env.PROPERTY_CONTEXT_ENABLED=previous.flag;}
});
