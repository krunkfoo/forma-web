const crypto=require('node:crypto');
const fs=require('node:fs/promises');
const {catalog,query}=require('../parcel/common');
const {createService:createParcelService}=require('../parcel');
const {decodeTiff}=require('./tiff');
const DEM_URL=process.env.USGS_3DEP_IMAGE_URL||'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer';
const TTL=30*24*60*60*1000;
const radians=Math.PI/180;
function frame(ring) {
  if(!Array.isArray(ring)||ring.length<4)throw Error('invalid ring');
  const lon=ring.map(p=>p[0]),lat=ring.map(p=>p[1]);
  const mid=(Math.min(...lat)+Math.max(...lat))/2;
  const metersEast=111320*Math.cos(mid*radians),metersNorth=110574;
  const bbox=[Math.min(...lon)-30/metersEast,Math.min(...lat)-30/metersNorth,Math.max(...lon)+30/metersEast,Math.max(...lat)+30/metersNorth];
  return {bbox,origin:[bbox[0],bbox[1]],metersEast,metersNorth,
    local:p=>[(p[0]-bbox[0])*metersEast,(p[1]-bbox[1])*metersNorth]};
}
async function deadline(fetchImpl,url,timeoutMs,read){
  const controller=new AbortController();let timer;
  try{return await Promise.race([
    (async()=>{const res=await fetchImpl(url,{signal:controller.signal});if(!res.ok)throw Error('provider unavailable');return read(res);})(),
    new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('provider timed out'));},timeoutMs);})
  ]);}finally{clearTimeout(timer);}
}
async function fetchBytes(fetchImpl,url,timeoutMs,type,maxBytes){return deadline(fetchImpl,url,timeoutMs,async res=>{if(!type.test(res.headers?.get('content-type')||''))throw Error('invalid provider media type');const b=Buffer.from(await res.arrayBuffer());if(b.length>maxBytes)throw Error('provider payload too large');return b;});}
async function fetchJson(fetchImpl,url,timeoutMs){return deadline(fetchImpl,url,timeoutMs,res=>res.json());}
function ringLocal(ring,f){return ring.map(f.local);}
function buildingRing(x){return x.ring||(x.geometry?.type==='MultiPolygon'?x.geometry.coordinates?.[0]?.[0]:x.geometry?.coordinates?.[0]);}
function normalizeBuildings(features,f){return features.slice(0,500).map(x=>{const ring=buildingRing(x);if(!Array.isArray(ring)||ring.length<4)return null;const h=Number(x.heightMeters??x.height??x.properties?.height);const heightMeters=Number.isFinite(h)&&h>0?h:null;return {id:x.id||null,ring:ringLocal(ring,f),heightMeters,displayHeightMeters:heightMeters??3.2,heightEstimated:heightMeters===null,heightSource:heightMeters===null?'One storey display estimate (3.2 m)':'Overture Maps',source:'Overture Maps buildings',license:'CDLA-Permissive-2.0',attribution:'© Overture Maps Foundation',year:x.year??(Number(process.env.OVERTURE_BUILDINGS_YEAR)||null)};}).filter(Boolean);}
async function endpointBuildings(f,fetchImpl,timeoutMs){let data;const file=process.env.OVERTURE_BUILDINGS_FILE;const endpoint=process.env.OVERTURE_BUILDINGS_ENDPOINT;if(file){data=JSON.parse(await fs.readFile(file,'utf8'));}else if(endpoint){const u=new URL(endpoint);u.searchParams.set('bbox',f.bbox.join(','));data=await fetchJson(fetchImpl,u.toString(),timeoutMs);}else throw Error('buildings provider not configured');if(!Array.isArray(data.features))throw Error('invalid buildings');return data.features.filter(x=>{const ring=buildingRing(x);if(!Array.isArray(ring))return false;const xs=ring.map(p=>p[0]),ys=ring.map(p=>p[1]);return Math.min(...xs)<=f.bbox[2]&&Math.max(...xs)>=f.bbox[0]&&Math.min(...ys)<=f.bbox[3]&&Math.max(...ys)>=f.bbox[1];});}
function createService({fetchImpl=global.fetch,parcelService=createParcelService({fetchImpl}),buildingsProvider=endpointBuildings,now=Date.now,timeoutMs=10000}={}){
  const cache=new Map(),inFlight=new Map();
  async function get({lat,lon,apn,county}){
    const parcelResult=apn?await parcelService.getByApn?.(apn,county):await parcelService.get(lat,lon);
    if(!parcelResult?.parcel)return {available:false,message:'Parcel lines are not available for this location.'};
    const parcel=parcelResult.parcel,id=crypto.createHash('sha256').update(`${county||parcel.source}:${parcel.apn}`).digest('hex');
    const existing=cache.get(id);if(existing&&existing.expires>now())return existing.package;
    if(inFlight.has(id))return inFlight.get(id);
    const job=(async()=>{
      const f=frame(parcel.ring),widthM=(f.bbox[2]-f.bbox[0])*f.metersEast,heightM=(f.bbox[3]-f.bbox[1])*f.metersNorth;
      let raster,resolution,demError;
      for(const tier of [{name:'1m',size:[Math.min(256,Math.max(2,Math.ceil(widthM))),Math.min(256,Math.max(2,Math.ceil(heightM)))]},{name:'1/3 arc-second',size:[Math.min(256,Math.max(2,Math.ceil(widthM/10))),Math.min(256,Math.max(2,Math.ceil(heightM/10)))]}]){
        try{const url=query(`${process.env.USGS_3DEP_IMAGE_URL||DEM_URL}/exportImage`,{bbox:f.bbox.join(','),bboxSR:'4326',imageSR:'4326',size:tier.size.join(','),format:'tiff',f:'image',pixelType:'F32',...(tier.name==='1m'&&process.env.USGS_3DEP_1M_MOSAIC_RULE?{mosaicRule:process.env.USGS_3DEP_1M_MOSAIC_RULE}:{}),...(tier.name!=='1m'&&process.env.USGS_3DEP_THIRD_ARC_MOSAIC_RULE?{mosaicRule:process.env.USGS_3DEP_THIRD_ARC_MOSAIC_RULE}:{})});raster=decodeTiff(await fetchBytes(fetchImpl,url,timeoutMs,/image\/(tiff|tif)|application\/(octet-stream|x-tiff)/i,2*1024*1024));resolution=tier.name;break;}catch(e){demError=e;}}
      if(!raster)throw demError||Error('terrain unavailable');
      const binary=Buffer.alloc(raster.heights.length*4);raster.heights.forEach((v,i)=>binary.writeFloatLE(v,i*4));
      const terrain={url:`/api/mt/site-package/terrain/${id}`,encoding:'Float32LE',width:raster.width,height:raster.height,units:'metres',resolution,requestedResolution:resolution,resolutionVerified:Boolean(resolution==='1m'?process.env.USGS_3DEP_1M_MOSAIC_RULE:process.env.USGS_3DEP_THIRD_ARC_MOSAIC_RULE),source:'USGS 3DEP ImageServer',sourceUrl:process.env.USGS_3DEP_IMAGE_URL||DEM_URL,year:null,license:'Public domain',originMeters:[0,heightM],spacingMeters:[widthM/raster.width,-heightM/raster.height],rowOrder:'north to south',crs:'Local equirectangular east/north metres from origin WGS84; suitable for display context'};
      let texture=null,textureBytes=null;
      try{textureBytes=await fetchBytes(fetchImpl,query(`${catalog.roof.url}/exportImage`,{bbox:f.bbox.join(','),bboxSR:'4326',imageSR:'4326',size:'1024,1024',format:'jpg',f:'image'}),timeoutMs,/image\/jpe?g/i,8*1024*1024);texture={url:`/api/mt/site-package/texture/${id}`,width:1024,height:1024,bbox:f.bbox,source:catalog.roof.source,sourceUrl:catalog.roof.url,year:null,license:catalog.roof.license,label:'Display only; not for measurements'};}catch{/* Optional image. */}
      let buildings=[],buildingsAvailable=false;try{buildings=normalizeBuildings(await buildingsProvider(f,fetchImpl,timeoutMs),f);buildingsAvailable=true;}catch{/* Optional footprints. */}
      if(buildings.some(b=>b.heightMeters===null)&&process.env.USGS_3DEP_DSM_IMAGE_URL){
        try{
          const dsm=decodeTiff(await fetchBytes(fetchImpl,query(`${process.env.USGS_3DEP_DSM_IMAGE_URL}/exportImage`,{bbox:f.bbox.join(','),bboxSR:'4326',imageSR:'4326',size:`${raster.width},${raster.height}`,format:'tiff',f:'image',pixelType:'F32'}),timeoutMs,/image\/(tiff|tif)|application\/(octet-stream|x-tiff)/i,2*1024*1024));
          if(dsm.width===raster.width&&dsm.height===raster.height)for(const b of buildings){
            if(b.heightMeters!==null)continue;
            const xs=b.ring.map(p=>p[0]),ys=b.ring.map(p=>p[1]);const x=(Math.min(...xs)+Math.max(...xs))/2,y=(Math.min(...ys)+Math.max(...ys))/2;
            const col=Math.max(0,Math.min(raster.width-1,Math.floor(x/widthM*raster.width))),row=Math.max(0,Math.min(raster.height-1,Math.floor((heightM-y)/heightM*raster.height)));
            const index=row*raster.width+col,height=dsm.heights[index]-raster.heights[index];
            if(Number.isFinite(height)&&height>=1&&height<=100){b.heightMeters=Math.round(height*10)/10;b.displayHeightMeters=b.heightMeters;b.heightEstimated=false;b.heightSource='USGS lidar first-return DSM minus 3DEP DEM';}
          }
        }catch{/* DSM is optional; retain explicit estimate. */}
      }
      const packageData={available:true,id,origin:{lon:f.origin[0],lat:f.origin[1]},bbox:f.bbox,crs:'Local east/north metres, WGS84 origin',terrain,texture,parcel:{apn:parcel.apn,ring:ringLocal(parcel.ring,f),source:parcel.source,sourceUrl:parcel.sourceUrl,year:null,license:'County public record',note:'County record, not a survey'},buildings,buildingsSource:{available:buildingsAvailable,source:'Overture Maps buildings',year:Number(process.env.OVERTURE_BUILDINGS_YEAR)||null,license:'CDLA-Permissive-2.0',attribution:'© Overture Maps Foundation'},note:'Context only, not a survey',fetchedAt:new Date(now()).toISOString()};
      cache.set(id,{package:packageData,binary,textureBytes,expires:now()+TTL});return packageData;
    })();inFlight.set(id,job);try{return await job;}finally{inFlight.delete(id);}
  }
  function getTerrain(id){const x=cache.get(id);return x&&x.expires>now()?x.binary:null;}
  function getTexture(id){const x=cache.get(id);return x&&x.expires>now()?x.textureBytes:null;}
  return {get,getTerrain,getTexture};
}
module.exports={createService,decodeTiff,frame};
